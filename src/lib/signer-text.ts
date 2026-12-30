import { signingLinkLifetimeSeconds } from "./envelope-deadline.ts";
import { type DbPool, getDb, queryMany, queryOne } from "./db/connection.ts";
import { recordAuditEvent } from "./services/audit.ts";
import { issueSigningLink } from "./services/signing-links.ts";
import { type SmsSender, createSmsSender } from "./services/sms.ts";

export class SignerTextError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
  }
}

/** Ten digits are read as North American. Empty clears the number. */
export function normalizePhone(input: string): string | null {
  const trimmed = input.trim();

  if (trimmed === "") return null;

  const digits = trimmed.replace(/[\s().-]/g, "");

  if (/^\+[1-9]\d{7,14}$/.test(digits)) return digits;
  if (/^1\d{10}$/.test(digits)) return `+${digits}`;
  if (/^\d{10}$/.test(digits)) return `+1${digits}`;

  throw new SignerTextError("Enter a phone number with its area code.", 400);
}

export async function listSignerPhones(
  userId: string,
  envelopeId: string,
  database: DbPool = getDb(),
): Promise<Record<string, string>> {
  const rows = await queryMany<{ id: string; phone: string }>(
    database,
    `SELECT s.id, s.phone FROM signers s JOIN envelopes e ON e.id = s.envelope_id
      WHERE e.id = $1 AND e.user_id = $2 AND s.phone IS NOT NULL`,
    [envelopeId, userId],
  );

  return Object.fromEntries(rows.map((row) => [row.id, row.phone]));
}

export async function saveSignerPhone(
  userId: string,
  envelopeId: string,
  signerId: string,
  input: string,
  database: DbPool = getDb(),
): Promise<string | null> {
  const phone = normalizePhone(input);
  const result = await database.query(
    `UPDATE signers SET phone = $1 WHERE id = $2 AND envelope_id = $3
      AND EXISTS (SELECT 1 FROM envelopes WHERE id = $3 AND user_id = $4)`,
    [phone, signerId, envelopeId, userId],
  );

  if (result.rowCount !== 1) {
    throw new SignerTextError("Signer not found.", 404);
  }

  return phone;
}

/** Texts the signer a new link. Their earlier link stops working. */
export async function textSigningLink(
  input: {
    envelopeId: string;
    phone: string;
    senderEmail: string;
    signerId: string;
    userId: string;
  },
  {
    database = getDb(),
    sender = createSmsSender(),
    now = Math.floor(Date.now() / 1000),
  }: { database?: DbPool; sender?: SmsSender | null; now?: number } = {},
): Promise<{ phone: string }> {
  const { envelopeId, signerId, userId } = input;
  const phone = await saveSignerPhone(
    userId,
    envelopeId,
    signerId,
    input.phone,
    database,
  );

  if (!phone) throw new SignerTextError("Enter a phone number first.", 400);
  if (!sender) throw new SignerTextError("Texting is not connected yet.", 503);

  const row = await queryOne<{
    delivery: string;
    email: string;
    envelopeStatus: string;
    expiresAt: number | null;
    signerStatus: string;
    tokenExpiresAt: number | null;
    tokenHash: string | null;
  }>(
    database,
    `SELECT e.delivery, e.status AS "envelopeStatus", e.expires_at AS "expiresAt",
        s.email, s.status AS "signerStatus", s.signing_token_hash AS "tokenHash",
        s.signing_token_expires_at AS "tokenExpiresAt"
      FROM signers s JOIN envelopes e ON e.id = s.envelope_id
      WHERE s.id = $1 AND e.id = $2 AND e.user_id = $3`,
    [signerId, envelopeId, userId],
  );

  if (!row || row.envelopeStatus !== "sent" || row.delivery === "embedded") {
    throw new SignerTextError(
      "Send the envelope first, then text the link.",
      409,
    );
  }

  if (row.signerStatus !== "notified") {
    throw new SignerTextError("It is not this person's turn to sign.", 409);
  }

  if (typeof row.expiresAt === "number" && row.expiresAt <= now) {
    throw new SignerTextError("This request has expired.", 409);
  }

  const link = await issueSigningLink({
    expiresInSeconds: signingLinkLifetimeSeconds(row.expiresAt, now),
    issuedAt: now,
  });
  const updated = await database.query(
    `UPDATE signers SET signing_token_hash = $1, signing_token_expires_at = $2
      WHERE id = $3 AND status = 'notified'`,
    [link.tokenHash, link.exp, signerId],
  );

  if (updated.rowCount !== 1) {
    throw new SignerTextError("It is not this person's turn to sign.", 409);
  }

  try {
    await sender.send({ body: `Your signing link: ${link.url}`, to: phone });
  } catch (error) {
    // The old link comes back, so a failed text takes nothing away.
    await database.query(
      `UPDATE signers SET signing_token_hash = $1, signing_token_expires_at = $2
        WHERE id = $3 AND signing_token_hash = $4`,
      [row.tokenHash, row.tokenExpiresAt, signerId, link.tokenHash],
    );
    throw error;
  }

  await recordAuditEvent(
    {
      actorEmail: input.senderEmail,
      actorType: "sender",
      createdAt: now,
      envelopeId,
      event: "reminded_manual",
      metadata: { channel: "sms", signerEmail: row.email, signerId },
    },
    database,
  );

  return { phone };
}

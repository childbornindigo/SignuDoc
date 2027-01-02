import { createRecipientDownloadLink } from "./downloads.ts";
import { signingLinkLifetimeSeconds } from "./envelope-deadline.ts";
import {
  type DbExecutor,
  type DbPool,
  getDb,
  queryMany,
  queryOne,
} from "./db/connection.ts";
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
    `UPDATE signers SET phone = $1,
      texted_at = CASE WHEN phone IS DISTINCT FROM $1 THEN NULL ELSE texted_at END
      WHERE id = $2 AND envelope_id = $3
      AND EXISTS (SELECT 1 FROM envelopes WHERE id = $3 AND user_id = $4)`,
    [phone, signerId, envelopeId, userId],
  );

  if (result.rowCount !== 1) {
    throw new SignerTextError("Signer not found.", 404);
  }

  return phone;
}

/** A second text of the same link is refused for this long. */
export const TEXT_AGAIN_AFTER_SECONDS = 5 * 60;

const TEXTED_JUST_NOW =
  "A text just went to this number. Wait 5 minutes to send another.";

export function buildInvitationText(input: {
  approver?: boolean;
  senderName: string;
  signerName: string;
  title: string;
  url: string;
}): string {
  const action = input.approver ? "approve" : "sign";

  return `Hi ${input.signerName}, ${input.senderName} asks you to ${action} "${input.title}": ${input.url}`;
}

export function buildSignedCopyText(input: {
  senderName: string;
  title: string;
  url: string;
}): string {
  return `"${input.title}" from ${input.senderName} is signed by everyone. Your copy (link works 7 days): ${input.url}`;
}

export function buildVoidedText(input: {
  senderName: string;
  title: string;
}): string {
  return `${input.senderName} cancelled "${input.title}". The link you were sent no longer works.`;
}

/** Marks a text as gone, so the button does not send it again at once. */
export async function markTexted(
  signerId: string,
  now: number | null,
  database: DbExecutor,
): Promise<void> {
  await database.query(`UPDATE signers SET texted_at = $1 WHERE id = $2`, [
    now,
    signerId,
  ]);
}

/** Texts each signer whose turn has just started. Never throws. */
export async function textNextSigners(input: {
  database: DbExecutor;
  envelopeId: string;
  now: number;
  sender: SmsSender | null;
  senderName: string;
  signers: readonly { id: string; name: string; role: string; url: string }[];
  title: string;
}): Promise<void> {
  for (const signer of input.signers) {
    try {
      const phone = (
        await readEnvelopePhones(input.envelopeId, input.database)
      ).get(signer.id);

      if (!input.sender || !phone) {
        throw new Error("No text sender or no number.");
      }

      await input.sender.send({
        message: buildInvitationText({
          approver: signer.role === "approver",
          senderName: input.senderName,
          signerName: signer.name,
          title: input.title,
          url: signer.url,
        }),
        to: phone,
      });
      await markTexted(signer.id, input.now, input.database);
    } catch (error) {
      console.error(
        `Failed to text the next signer of envelope ${input.envelopeId}:`,
        error,
      );
    }
  }
}

async function textSignedCopy(input: {
  database: DbExecutor;
  envelopeId: string;
  phone: string;
  sender: SmsSender;
  senderName: string;
  signerId: string;
  title: string;
}): Promise<void> {
  // A new link replaces the stored one, so the old one is kept to put back.
  const previous = await queryOne<{
    createdAt: number;
    expiresAt: number;
    tokenHash: string;
  }>(
    input.database,
    `SELECT token_hash AS "tokenHash", expires_at AS "expiresAt",
        created_at AS "createdAt"
      FROM recipient_download_tokens
      WHERE envelope_id = $1 AND signer_id = $2 AND file_type = 'signed'`,
    [input.envelopeId, input.signerId],
  );
  const link = await createRecipientDownloadLink(
    {
      envelopeId: input.envelopeId,
      fileType: "signed",
      signerId: input.signerId,
    },
    { database: input.database },
  );

  const message = {
    message: buildSignedCopyText({
      senderName: input.senderName,
      title: input.title,
      url: link.url,
    }),
    to: input.phone,
  };

  try {
    await input.sender.send(message);
  } catch (error) {
    if (previous) {
      await input.database.query(
        `UPDATE recipient_download_tokens
          SET token_hash = $1, expires_at = $2, created_at = $3
          WHERE envelope_id = $4 AND signer_id = $5 AND file_type = 'signed'
            AND token_hash = $6`,
        [
          previous.tokenHash,
          previous.expiresAt,
          previous.createdAt,
          input.envelopeId,
          input.signerId,
          link.tokenHash,
        ],
      );
    }

    throw error;
  }
}

/**
 * Texts every signer a link to the finished document. Never throws: one bad
 * number does not cost the others their copy.
 */
export async function textSignedCopies(input: {
  database: DbExecutor;
  envelopeId: string;
  sender: SmsSender | null;
  senderName: string;
  signerIds: readonly string[];
  title: string;
}): Promise<void> {
  for (const signerId of input.signerIds) {
    try {
      const phone = (
        await readEnvelopePhones(input.envelopeId, input.database)
      ).get(signerId);

      if (!input.sender || !phone) {
        throw new Error("No text sender or no number.");
      }

      await textSignedCopy({
        ...input,
        phone,
        sender: input.sender,
        signerId,
      });
      await markTexted(signerId, Math.floor(Date.now() / 1000), input.database);
    } catch (error) {
      console.error(
        `Failed to text the signed copy of envelope ${input.envelopeId}:`,
        error,
      );
    }
  }
}

/** Every number saved on an envelope, by signer id. Callers check access. */
export async function readEnvelopePhones(
  envelopeId: string,
  database: DbExecutor,
): Promise<Map<string, string>> {
  const rows = await queryMany<{ id: string; phone: string }>(
    database,
    `SELECT id, phone FROM signers WHERE envelope_id = $1 AND phone IS NOT NULL`,
    [envelopeId],
  );

  return new Map(rows.map((row) => [row.id, row.phone]));
}

/** Texts the signer a new link. Their earlier link stops working. */
export async function textSigningLink(
  input: {
    envelopeId: string;
    phone: string;
    senderEmail: string;
    senderName: string;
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
    name: string;
    role: string;
    textedAt: number | null;
    title: string;
    signerStatus: string;
    tokenExpiresAt: number | null;
    tokenHash: string | null;
  }>(
    database,
    `SELECT e.delivery, e.status AS "envelopeStatus", e.expires_at AS "expiresAt",
        e.title, s.name, s.role, s.texted_at AS "textedAt",
        s.email, s.status AS "signerStatus", s.signing_token_hash AS "tokenHash",
        s.signing_token_expires_at AS "tokenExpiresAt"
      FROM signers s JOIN envelopes e ON e.id = s.envelope_id
      WHERE s.id = $1 AND e.id = $2 AND e.user_id = $3`,
    [signerId, envelopeId, userId],
  );

  // A finished envelope that went by text: send the signed copy again.
  if (row?.envelopeStatus === "completed" && row.delivery === "text") {
    const claimed = await database.query(
      `UPDATE signers SET texted_at = $2 WHERE id = $1
          AND (texted_at IS NULL OR texted_at <= $3)`,
      [signerId, now, now - TEXT_AGAIN_AFTER_SECONDS],
    );

    if (claimed.rowCount !== 1) {
      throw new SignerTextError(TEXTED_JUST_NOW, 409);
    }

    const release = () => markTexted(signerId, row.textedAt, database);

    await textSignedCopy({
      database,
      envelopeId,
      phone,
      sender,
      senderName: input.senderName,
      signerId,
      title: row.title,
    }).catch(async (error: unknown) => {
      await release();
      throw error;
    });

    return { phone };
  }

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
  // One statement, so of two presses at once only one sends.
  const updated = await database.query(
    `UPDATE signers SET signing_token_hash = $1, signing_token_expires_at = $2,
        texted_at = $4
      WHERE id = $3 AND status = 'notified'
        AND (texted_at IS NULL OR texted_at <= $5)`,
    [link.tokenHash, link.exp, signerId, now, now - TEXT_AGAIN_AFTER_SECONDS],
  );

  if (updated.rowCount !== 1) {
    throw new SignerTextError(TEXTED_JUST_NOW, 409);
  }

  try {
    await sender.send({
      message: buildInvitationText({
        approver: row.role === "approver",
        senderName: input.senderName,
        signerName: row.name,
        title: row.title,
        url: link.url,
      }),
      to: phone,
    });
  } catch (error) {
    // The old link comes back, so a failed text takes nothing away.
    await database.query(
      `UPDATE signers SET signing_token_hash = $1, signing_token_expires_at = $2,
          texted_at = $5
        WHERE id = $3 AND signing_token_hash = $4`,
      [
        row.tokenHash,
        row.tokenExpiresAt,
        signerId,
        link.tokenHash,
        row.textedAt,
      ],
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

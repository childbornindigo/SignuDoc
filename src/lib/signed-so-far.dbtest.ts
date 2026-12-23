import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { PDFDocument } from "pdf-lib";
import type pg from "pg";

import { openTestDatabase } from "./db/test-database.ts";
import * as downloads from "./downloads.ts";
import { ELECTRONIC_RECORDS_DISCLOSURE_VERSION } from "./electronic-records-disclosure.ts";
import { verifyAuditChain } from "./services/audit.ts";
import { issueSigningLink } from "./services/signing-links.ts";
import {
  createStorageService,
  type StorageService,
} from "./services/storage.ts";
import { recordSignerConsent, submitSigningForToken } from "./signing.ts";

// The copy a sender can read while others are still to sign, against a real
// Postgres. Run with `npm run test:db`.

process.env.APP_URL ??= "https://sign.example.test";

const DAY = 24 * 60 * 60;
const DRAWN_SIGNATURE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

let database: pg.Pool;
let storageDir: string;
let storageService: StorageService;
const createdUsers: string[] = [];

before(async () => {
  database = await openTestDatabase();
  globalThis.__signudocPgPool = database;
  storageDir = await mkdtemp(path.join(tmpdir(), "signudoc-so-far-"));
  Object.assign(process.env, {
    EMAIL_CAPTURE_DIR: path.join(storageDir, "outbox"),
    EMAIL_DRIVER: "capture",
    STORAGE_DRIVER: "local",
    STORAGE_LOCAL_DIR: storageDir,
  });
  storageService = createStorageService();
});

after(async () => {
  await database.query(`delete from public."user" where id = any($1)`, [
    createdUsers,
  ]);
  await database.end();
  await rm(storageDir, { force: true, recursive: true });
});

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** An envelope out to a renter first and the shop second. */
async function createTwoSignerEnvelope() {
  const userId = randomUUID();
  const envelopeId = randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const sourcePdf = await PDFDocument.create();

  sourcePdf.addPage([612, 792]);

  const sourcePdfBytes = await sourcePdf.save();
  const sourcePdfKey = `test/${envelopeId}.pdf`;

  await storageService.putObject({
    body: sourcePdfBytes,
    contentType: "application/pdf",
    key: sourcePdfKey,
  });
  createdUsers.push(userId);
  await database.query(
    `insert into public."user" (id, name, email, role) values ($1, 'Sam Sender', $2, 'user')`,
    [userId, `${userId}@example.test`],
  );
  await database.query(
    `
      insert into envelopes (
        id, user_id, title, status, source_pdf_key, source_pdf_filename,
        source_pdf_size_bytes, page_count, source_pdf_hash, sent_at, expires_at
      ) values ($1, $2, 'Rental', 'sent', $3, 'rental.pdf', $4, 1, $5, $6, $7)
    `,
    [
      envelopeId,
      userId,
      sourcePdfKey,
      sourcePdfBytes.length,
      sha256(sourcePdfBytes),
      now,
      now + DAY,
    ],
  );
  await database.query(
    `insert into envelope_pages (id, envelope_id, page_number, width_pt, height_pt) values ($1, $2, 1, 612, 792)`,
    [randomUUID(), envelopeId],
  );

  const signers = [];

  for (const [order, name] of [
    [1, "Riley Renter"],
    [2, "Shop Desk"],
  ] as const) {
    const signerId = randomUUID();
    const fieldId = randomUUID();

    await database.query(
      `
        insert into signers (id, envelope_id, name, email, sign_order, status)
        values ($1, $2, $3, $4, $5, 'pending')
      `,
      [signerId, envelopeId, name, `${signerId}@example.test`, order],
    );
    await database.query(
      `
        insert into fields (id, envelope_id, signer_id, type, page, x, y, width, height)
        values ($1, $2, $3, 'signature', 1, 0.1, $4, 0.2, 0.1)
      `,
      [fieldId, envelopeId, signerId, order * 0.2],
    );
    signers.push({ fieldId, signerId });
  }

  return { envelopeId, renter: signers[0]!, shop: signers[1]!, userId };
}

async function sign(signer: { fieldId: string; signerId: string }) {
  const now = Math.floor(Date.now() / 1000);
  const link = await issueSigningLink({ expiresInSeconds: DAY, issuedAt: now });

  await database.query(
    `
      update signers
      set status = 'notified', signing_token_hash = $2,
        signing_token_expires_at = $3, last_notified_at = $4
      where id = $1
    `,
    [signer.signerId, link.tokenHash, link.exp, now],
  );
  await recordSignerConsent(
    link.token,
    { disclosureVersion: ELECTRONIC_RECORDS_DISCLOSURE_VERSION },
    { database },
  );
  await submitSigningForToken(
    link.token,
    {
      clientTimezoneOffsetMinutes: 0,
      fields: [
        {
          fieldId: signer.fieldId,
          imageDataUrl: DRAWN_SIGNATURE,
          inputMethod: "drawn",
          type: "signature",
        },
      ],
    },
    { database },
  );
}

const soFar = (userId: string, envelopeId: string) =>
  downloads.getSenderSignedSoFarDownload(userId, envelopeId, { database });

const refusedWith = (statusCode: number) => (error: unknown) =>
  error instanceof downloads.DownloadAccessError &&
  error.statusCode === statusCode;

/** Everything the site keeps about the envelope, to show a read left it be. */
async function stored(envelopeId: string) {
  const { rows } = await database.query(
    `
      select
        (select to_jsonb(e) from envelopes e where id = $1) as envelope,
        (select jsonb_agg(to_jsonb(s) order by s.id) from signers s where envelope_id = $1) as signers,
        (select jsonb_agg(to_jsonb(f) order by f.id) from fields f where envelope_id = $1) as fields,
        (select count(*) from audit_events where envelope_id = $1) as events
    `,
    [envelopeId],
  );

  return rows[0];
}

async function drawnImages(pdf: Uint8Array) {
  const document = await PDFDocument.load(pdf);

  return document.context
    .enumerateIndirectObjects()
    .filter(
      ([, object]) =>
        /\/Subtype \/Image\b/.test(object.toString()) &&
        !/\/ColorSpace \/DeviceGray/.test(object.toString()),
    ).length;
}

test("the renter's signed copy is readable while the shop is still to sign, and changes nothing", async () => {
  const envelope = await createTwoSignerEnvelope();

  await assert.rejects(
    soFar(envelope.userId, envelope.envelopeId),
    refusedWith(409),
    "nobody has signed yet",
  );
  await sign(envelope.renter);

  const before = await stored(envelope.envelopeId);
  const copy = await soFar(envelope.userId, envelope.envelopeId);

  assert.ok("body" in copy);
  assert.equal(await drawnImages(copy.body), 1);
  assert.deepEqual(await stored(envelope.envelopeId), before);
  assert.equal(before.envelope.status, "sent");
  assert.equal(before.envelope.signed_pdf_key, null);
  // files/signed keeps its meaning
  await assert.rejects(
    downloads.getSenderEnvelopeDownload(
      envelope.userId,
      envelope.envelopeId,
      "signed",
      { database },
    ),
    refusedWith(409),
  );
});

test("another account cannot read the copy", async () => {
  const envelope = await createTwoSignerEnvelope();
  const other = await createTwoSignerEnvelope();

  await sign(envelope.renter);
  await assert.rejects(
    soFar(other.userId, envelope.envelopeId),
    refusedWith(404),
  );
});

test("the final document and certificate are the ones made at completion, whatever was read before", async () => {
  const envelope = await createTwoSignerEnvelope();

  await sign(envelope.renter);
  await soFar(envelope.userId, envelope.envelopeId);
  await sign(envelope.shop);

  const finished = await stored(envelope.envelopeId);

  assert.equal(finished.envelope.status, "completed");

  for (const [type, fingerprint] of [
    ["signed", finished.envelope.signed_pdf_sha256],
    ["evidence", finished.envelope.evidence_sha256],
  ] as const) {
    const file = await downloads.getSenderEnvelopeDownload(
      envelope.userId,
      envelope.envelopeId,
      type,
      { database },
    );
    const { body } = await storageService.getObject(file.key);

    assert.equal(sha256(body), fingerprint);
    if (type === "signed") {
      assert.equal(await drawnImages(body), 2);
    }
  }

  await assert.rejects(
    soFar(envelope.userId, envelope.envelopeId),
    refusedWith(409),
  );
  assert.deepEqual(await stored(envelope.envelopeId), finished);
  assert.equal(
    (await verifyAuditChain(envelope.envelopeId, database)).ok,
    true,
  );
});

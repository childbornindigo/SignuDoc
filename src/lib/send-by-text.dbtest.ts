import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { PDFDocument } from "pdf-lib";
import type pg from "pg";

import { openTestDatabase } from "./db/test-database.ts";
import { sendDraftEnvelope, voidSentEnvelope } from "./envelopes.ts";
import type { SmsMessage, SmsSender } from "./services/sms.ts";
import {
  createStorageService,
  type StorageService,
} from "./services/storage.ts";
import { sendFreshDownloadLinks } from "./download-renewal.ts";
import { getPublicEnvelopeDownloadForToken } from "./downloads.ts";
import { saveSignerPhone, textSigningLink } from "./signer-text.ts";
import {
  getSigningPayloadForToken,
  recordSignerConsent,
  submitSigningForToken,
} from "./signing.ts";

// An envelope sent by text, on a real Postgres, with no email provider set and
// a stand-in for the text sender. Nothing leaves the machine: fetch throws.

process.env.APP_URL ??= "https://sign.example.test";

const DRAWN_SIGNATURE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

let database: pg.Pool;
let workDir: string;
let storageService: StorageService;
const createdUsers: string[] = [];
const realFetch = globalThis.fetch;

before(async () => {
  database = await openTestDatabase();
  globalThis.__signudocPgPool = database;
  workDir = await mkdtemp(path.join(tmpdir(), "signudoc-by-text-"));

  for (const key of [
    "EMAIL_DRIVER",
    "EMAIL_CAPTURE_DIR",
    "RESEND_API_KEY",
    "SMTP_HOST",
    "SMS_SEND_URL",
    "SMS_SEND_KEY",
  ]) {
    delete process.env[key];
  }

  Object.assign(process.env, {
    STORAGE_DRIVER: "local",
    STORAGE_LOCAL_DIR: workDir,
  });
  globalThis.fetch = () => Promise.reject(new Error("network is blocked"));
  storageService = createStorageService();
});

after(async () => {
  globalThis.fetch = realFetch;
  await database.query(`delete from public."user" where id = any($1)`, [
    createdUsers,
  ]);
  await database.end();
  await rm(workDir, { force: true, recursive: true });
});

function standIn(refuse = false) {
  const sent: SmsMessage[] = [];
  const sender: SmsSender = {
    send: async (message) => {
      if (refuse) throw new Error("The text was not accepted (400).");
      sent.push(message);
    },
  };

  return { sender, sent };
}

const linkIn = (message: SmsMessage) => message.message.split(/\s/).at(-1)!;
const tokenIn = (message: SmsMessage) => linkIn(message).split("/").at(-1)!;

async function createDraft(names: string[], { phones = names.length } = {}) {
  const userId = randomUUID();
  const envelopeId = randomUUID();
  const pdf = await PDFDocument.create();

  pdf.addPage([612, 792]);

  const bytes = await pdf.save();
  const key = `test/${envelopeId}.pdf`;

  await storageService.putObject({
    body: bytes,
    contentType: "application/pdf",
    key,
  });
  createdUsers.push(userId);
  await database.query(
    `insert into public."user" (id, name, email, role) values ($1, 'Sam Sender', $2, 'user')`,
    [userId, `${userId}@example.test`],
  );
  await database.query(
    `insert into envelopes (id, user_id, title, status, source_pdf_key, source_pdf_filename,
       source_pdf_size_bytes, page_count, source_pdf_hash)
     values ($1, $2, 'Client agreement', 'draft', $3, 'a.pdf', $4, 1, $5)`,
    [
      envelopeId,
      userId,
      key,
      bytes.length,
      createHash("sha256").update(bytes).digest("hex"),
    ],
  );
  await database.query(
    `insert into envelope_pages (id, envelope_id, page_number, width_pt, height_pt)
     values ($1, $2, 1, 612, 792)`,
    [randomUUID(), envelopeId],
  );

  const signers: { id: string; fieldId: string }[] = [];

  for (const [index, name] of names.entries()) {
    const id = randomUUID();
    const fieldId = randomUUID();

    await database.query(
      `insert into signers (id, envelope_id, name, email, sign_order, status)
       values ($1, $2, $3, $4, $5, 'pending')`,
      [id, envelopeId, name, `${id}@example.test`, index + 1],
    );
    await database.query(
      `insert into fields (id, envelope_id, signer_id, type, page, x, y, width, height, required)
       values ($1, $2, $3, 'signature', 1, 0.1, $4, 0.3, 0.05, true)`,
      [fieldId, envelopeId, id, 0.1 + index * 0.1],
    );

    if (index < phones) {
      await saveSignerPhone(
        userId,
        envelopeId,
        id,
        `416555010${String(index)}`,
        database,
      );
    }

    signers.push({ fieldId, id });
  }

  return { envelopeId, signers, userId };
}

function send(
  draft: { envelopeId: string; userId: string },
  sender: SmsSender,
) {
  return sendDraftEnvelope(
    draft.userId,
    draft.envelopeId,
    {
      delivery: "text",
      offerSignNow: true,
      senderEmail: "sam@example.test",
      senderName: "Sam Sender",
    },
    { database, smsSender: sender },
  );
}

async function sign(token: string, fieldId: string, sender: SmsSender) {
  const payload = await getSigningPayloadForToken(token, { database });

  assert.ok("disclosure" in payload);
  await recordSignerConsent(
    token,
    { disclosureVersion: payload.disclosure.version },
    { database },
  );

  return submitSigningForToken(
    token,
    {
      clientTimezoneOffsetMinutes: 0,
      fields: [
        {
          fieldId,
          imageDataUrl: DRAWN_SIGNATURE,
          inputMethod: "drawn",
          type: "signature",
        },
      ],
    },
    { database, smsSender: sender, storageService },
  );
}

async function envelope(envelopeId: string) {
  const result = await database.query(
    "select status, delivery, sent_at from envelopes where id = $1",
    [envelopeId],
  );

  return result.rows[0] as {
    status: string;
    delivery: string;
    sent_at: number | null;
  };
}

test("(a)(b)(f) each signer gets one link in turn, then each gets the signed copy", async () => {
  const draft = await createDraft(["Ann One", "Bob Two", "Cat Three"]);
  const { sender, sent } = standIn();
  const result = await send(draft, sender);

  assert.equal("signNowPath" in result, false);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.to, "+14165550100");
  assert.equal(
    sent[0]!.message,
    `Hi Ann One, Sam Sender asks you to sign "Client agreement": ${linkIn(sent[0]!)}`,
  );
  assert.deepEqual([(await envelope(draft.envelopeId)).delivery], ["text"]);

  const first = await sign(
    tokenIn(sent[0]!),
    draft.signers[0]!.fieldId,
    sender,
  );

  assert.match(first.redirectPath, /by=text/);
  assert.equal(sent.length, 2);
  assert.equal(sent[1]!.to, "+14165550101");
  await sign(tokenIn(sent[1]!), draft.signers[1]!.fieldId, sender);
  assert.equal(sent.length, 3);
  assert.equal(sent[2]!.to, "+14165550102");
  await sign(tokenIn(sent[2]!), draft.signers[2]!.fieldId, sender);
  assert.equal((await envelope(draft.envelopeId)).status, "completed");

  const copies = sent.slice(3);

  assert.deepEqual(
    copies.map((copy) => copy.to),
    ["+14165550100", "+14165550101", "+14165550102"],
  );

  for (const copy of copies) {
    assert.match(
      copy.message,
      /^"Client agreement" from Sam Sender is signed by everyone\. Your copy \(link works 7 days\): https:\/\/sign\.example\.test\/\S+$/,
    );

    const file = await getPublicEnvelopeDownloadForToken(tokenIn(copy), {
      database,
    });

    assert.ok(file);
  }

  // A link that has expired is renewed by text, not email.
  const token = tokenIn(copies[0]!);

  await database.query(
    "update recipient_download_tokens set created_at = 0, expires_at = 1 where envelope_id = $1",
    [draft.envelopeId],
  );

  const renewed = await sendFreshDownloadLinks(token, {
    database,
    smsSender: sender,
  });

  assert.equal(renewed.maskedEmail, "the number ending 0100");
  assert.equal(sent.length, 7);
});

test("(c) a refused text puts the agreement back to draft and says so", async () => {
  const draft = await createDraft(["Ann One"]);
  const { sender } = standIn(true);

  await assert.rejects(
    send(draft, sender),
    /The text to Ann One was not accepted, so this is still a draft/,
  );

  const row = await envelope(draft.envelopeId);

  assert.equal(row.status, "draft");
  assert.equal(row.delivery, "email");
  assert.equal(row.sent_at, null);

  const again = standIn();

  await send(draft, again.sender);
  assert.equal(again.sent.length, 1);
});

test("(d) missing numbers are named before anything goes out", async () => {
  const draft = await createDraft(["Ann One", "Bob Two", "Cat Three"], {
    phones: 1,
  });
  const { sender, sent } = standIn();

  await assert.rejects(
    send(draft, sender),
    /Add a mobile number for Bob Two, Cat Three before sending by text/,
  );
  assert.equal(sent.length, 0);
  assert.equal((await envelope(draft.envelopeId)).status, "draft");
});

test("(e) a second press gives no second text", async () => {
  const draft = await createDraft(["Ann One"]);
  const { sender, sent } = standIn();
  const results = await Promise.allSettled([
    send(draft, sender),
    send(draft, sender),
  ]);

  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(sent.length, 1);
  await assert.rejects(send(draft, sender), /Only draft envelopes/);

  const press = () =>
    textSigningLink(
      {
        envelopeId: draft.envelopeId,
        phone: "4165550100",
        senderEmail: "sam@example.test",
        senderName: "Sam Sender",
        signerId: draft.signers[0]!.id,
        userId: draft.userId,
      },
      { database, sender },
    );

  await assert.rejects(press(), /A text just went/);
  assert.equal(sent.length, 1);
});

test("cancelling texts the person who was invited, and no one else", async () => {
  const draft = await createDraft(["Ann One", "Bob Two"]);
  const { sender, sent } = standIn();

  await send(draft, sender);
  await voidSentEnvelope(
    draft.userId,
    draft.envelopeId,
    { senderEmail: "sam@example.test", senderName: "Sam Sender" },
    { database, smsSender: sender },
  );

  assert.equal((await envelope(draft.envelopeId)).status, "voided");
  assert.equal(sent.length, 2);
  assert.equal(
    sent[1]!.message,
    'Sam Sender cancelled "Client agreement". The link you were sent no longer works.',
  );
});

test("a refused re-send leaves the signed copy link working", async () => {
  const draft = await createDraft(["Ann One"]);
  const { sender, sent } = standIn();

  await send(draft, sender);
  await sign(tokenIn(sent[0]!), draft.signers[0]!.fieldId, sender);
  await database.query(
    "update signers set texted_at = null where envelope_id = $1",
    [draft.envelopeId],
  );
  await assert.rejects(
    textSigningLink(
      {
        envelopeId: draft.envelopeId,
        phone: "4165550100",
        senderEmail: "sam@example.test",
        senderName: "Sam Sender",
        signerId: draft.signers[0]!.id,
        userId: draft.userId,
      },
      { database, sender: standIn(true).sender },
    ),
    /not accepted/,
  );
  assert.ok(
    await getPublicEnvelopeDownloadForToken(tokenIn(sent[1]!), { database }),
  );
});

test("no email provider was set and nothing was written to an outbox", async () => {
  assert.equal(process.env.EMAIL_DRIVER, undefined);
  assert.equal((await readdir(workDir)).includes("outbox"), false);
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import type pg from "pg";

import { openTestDatabase } from "./db/test-database.ts";
import {
  listSignerPhones,
  saveSignerPhone,
  textSigningLink,
} from "./signer-text.ts";

process.env.APP_URL = "https://sign.example.test";

let database: pg.Pool;

before(async () => {
  database = await openTestDatabase();
});

after(async () => {
  await database.end();
});

async function create(status: "draft" | "sent") {
  const userId = randomUUID();
  const envelopeId = randomUUID();
  const signerId = randomUUID();

  await database.query(
    `insert into public."user" (id, name, email, role) values ($1, 'S', $2, 'user')`,
    [userId, `${userId}@example.test`],
  );
  await database.query(
    `insert into envelopes (id, user_id, title, status, source_pdf_key, source_pdf_filename,
       source_pdf_size_bytes, page_count, source_pdf_hash)
     values ($1, $2, 'Contract words', $3, $4, 'a.pdf', 10, 1, $5)`,
    [envelopeId, userId, status, `test/${envelopeId}.pdf`, "a".repeat(64)],
  );
  await database.query(
    `insert into signers (id, envelope_id, name, email, sign_order, status)
     values ($1, $2, 'Jo', 'jo@example.test', 1, $3)`,
    [signerId, envelopeId, status === "sent" ? "notified" : "pending"],
  );

  return {
    envelopeId,
    senderEmail: "s@example.test",
    senderName: "Sam Sender",
    signerId,
    userId,
  };
}

async function hash(signerId: string) {
  const result = await database.query(
    "select signing_token_hash as h from signers where id = $1",
    [signerId],
  );

  return result.rows[0].h as string | null;
}

test("texts the signer's link to the typed number and keeps the number", async () => {
  const ids = await create("sent");
  const sent: { message: string; to: string }[] = [];

  await textSigningLink(
    { ...ids, phone: "(416) 555-0100" },
    { database, sender: { send: async (m) => void sent.push(m) } },
  );

  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.to, "+14165550100");
  assert.match(
    sent[0]!.message,
    /^Hi Jo, Sam Sender asks you to sign "Contract words": https:\/\/sign\.example\.test\/sign\/\S+$/,
  );
  assert.notEqual(await hash(ids.signerId), null);
  assert.deepEqual(
    await listSignerPhones(ids.userId, ids.envelopeId, database),
    { [ids.signerId]: "+14165550100" },
  );
});

test("a draft, a failed send and another user send nothing that stays", async () => {
  const draft = await create("draft");
  const sent: unknown[] = [];
  const sender = { send: async (m: unknown) => void sent.push(m) };

  await assert.rejects(
    textSigningLink({ ...draft, phone: "4165550100" }, { database, sender }),
    /Send the envelope first/,
  );
  await assert.rejects(
    saveSignerPhone(
      randomUUID(),
      draft.envelopeId,
      draft.signerId,
      "4165550100",
      database,
    ),
    /Signer not found/,
  );
  assert.equal(sent.length, 0);

  const ids = await create("sent");

  await assert.rejects(
    textSigningLink(
      { ...ids, phone: "4165550100" },
      {
        database,
        sender: { send: async () => Promise.reject(new Error("down")) },
      },
    ),
    /down/,
  );
  assert.equal(await hash(ids.signerId), null);
});

test("renaming the signer drops the number; other edits keep it", async () => {
  const ids = await create("draft");
  const phones = () => listSignerPhones(ids.userId, ids.envelopeId, database);

  await saveSignerPhone(
    ids.userId,
    ids.envelopeId,
    ids.signerId,
    "4165550100",
    database,
  );
  await database.query(
    "update signers set name = name, email = 'new@example.test' where id = $1",
    [ids.signerId],
  );
  assert.equal(Object.keys(await phones()).length, 1);
  await database.query(
    "update signers set name = 'Someone Else' where id = $1",
    [ids.signerId],
  );
  assert.deepEqual(await phones(), {});
});

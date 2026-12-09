import assert from "node:assert/strict";
import { test } from "node:test";

import { issueSupabaseUploadUrl } from "./supabase.ts";

const ENV = {
  SUPABASE_SERVICE_ROLE_KEY: "service-key",
  SUPABASE_STORAGE_BUCKET: "signudoc",
  SUPABASE_URL: "https://project.supabase.co",
} as never;

test("a signed upload URL is minted for exactly one pending object and returned absolute", async () => {
  const calls: { body: unknown; headers: Record<string, string>; method?: string; url: string }[] = [];
  const out = await issueSupabaseUploadUrl({
    env: ENV,
    fetchImpl: (async (url: string, init: RequestInit) => {
      calls.push({ body: init.body, headers: init.headers as Record<string, string>, method: init.method, url: String(url) });

      if (String(url).endsWith("/storage/v1/bucket")) return new Response("", { status: 409 });

      return new Response(JSON.stringify({ url: "/object/upload/sign/signudoc/uploads/u1.pdf?token=t" }), { status: 200 });
    }) as never,
    key: "uploads/user/u1.pdf",
  });

  assert.equal(calls.length, 2, "bucket create, then the signature");
  assert.equal(calls[0].url, "https://project.supabase.co/storage/v1/bucket");
  assert.equal(calls[1].method, "POST");
  assert.equal(calls[1].url, "https://project.supabase.co/storage/v1/object/upload/sign/signudoc/uploads/user/u1.pdf");
  assert.equal(calls[1].headers.Authorization, "Bearer service-key");
  assert.equal(out.url, "https://project.supabase.co/storage/v1/object/upload/sign/signudoc/uploads/u1.pdf?token=t");
  assert.equal(out.key, "uploads/user/u1.pdf");
  assert.equal(out.bucketName, "signudoc");
});

test("a store that refuses the signature is an error, not a silent local fallback", async () => {
  let call = 0;
  await assert.rejects(
    () =>
      issueSupabaseUploadUrl({
        env: ENV,
        fetchImpl: (async () => {
          call += 1;

          // first call creates the bucket (idempotent, will answer 409 in the wild), second asks for the signature
          return call === 1 ? new Response("", { status: 200 }) : new Response("nope", { status: 500 });
        }) as never,
        key: "uploads/user/u2.pdf",
      }),
    /Supabase signed upload URL failed/,
  );
});

test("a bucket that cannot be created stops before a URL is handed out", async () => {
  await assert.rejects(
    () =>
      issueSupabaseUploadUrl({
        env: ENV,
        fetchImpl: (async () => new Response("denied", { status: 403 })) as never,
        key: "uploads/user/u3.pdf",
      }),
    /could not be created/,
  );
});

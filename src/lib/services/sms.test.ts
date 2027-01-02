import assert from "node:assert/strict";
import { test } from "node:test";

import { createSmsSender } from "./sms.ts";

test("posts {to, message} with the key, and refuses a bad answer", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const realFetch = globalThis.fetch;
  let status = 200;

  globalThis.fetch = ((url: string, init: RequestInit) => {
    calls.push({ init, url });

    return Promise.resolve(new Response("{}", { status }));
  }) as typeof fetch;

  try {
    const sender = createSmsSender({
      SMS_SEND_KEY: "k",
      SMS_SEND_URL: "https://texts.example.test/send",
    })!;

    await sender.send({ message: "hi", to: "+14165550100" });
    assert.deepEqual(JSON.parse(calls[0]!.init.body as string), {
      message: "hi",
      to: "+14165550100",
    });
    assert.equal(
      (calls[0]!.init.headers as Record<string, string>)["x-api-key"],
      "k",
    );
    status = 500;
    await assert.rejects(
      sender.send({ message: "hi", to: "+14165550100" }),
      /not accepted \(500\)/,
    );
    assert.equal(createSmsSender({ SMS_SEND_KEY: "k" }), null);
  } finally {
    globalThis.fetch = realFetch;
  }
});

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";

// What POST /api/v1/envelopes/{id}/void reads from its body. The key check,
// the void itself and the answer are stand-ins: no database, no email.

const calls: { notify?: unknown; reason?: unknown }[] = [];

Object.assign(globalThis, { __voidRouteCalls: calls });

const STUBS: Record<string, string> = {
  "@/lib/api/body": new URL("./body.ts", import.meta.url).href,
  "@/lib/api/http": new URL("./http.ts", import.meta.url).href,
  "@/lib/api/envelopes": stub(
    `export async function getApiEnvelope(userId, id) { return { id }; }`,
  ),
  "@/lib/api/route": stub(
    `export function handleApi(request, scope, category, handler) {
       return handler({ actor: { email: "sam@example.test", name: "Sam", userId: "u1" } });
     }`,
  ),
  "@/lib/envelopes": stub(
    `export async function voidSentEnvelope(userId, envelopeId, input) {
       globalThis.__voidRouteCalls.push(input);
     }`,
  ),
};

function stub(source: string) {
  return `data:text/javascript,${encodeURIComponent(source)}`;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const stubbed = STUBS[specifier];

    if (stubbed) {
      return { shortCircuit: true, url: stubbed };
    }

    if (/^next\/[a-z-]+$/.test(specifier)) {
      return nextResolve(`${specifier}.js`, context);
    }

    return nextResolve(specifier, context);
  },
});

const { POST } = await import("../../app/api/v1/envelopes/[id]/void/route.ts");

async function voidWith(body?: unknown) {
  return POST(
    new Request("https://sign.example.test/api/v1/envelopes/e1/void", {
      body: body === undefined ? undefined : JSON.stringify(body),
      method: "POST",
    }),
    { params: Promise.resolve({ id: "e1" }) },
  );
}

beforeEach(() => {
  calls.length = 0;
});

test("notify false reaches the void", async () => {
  const response = await voidWith({ notify: false, reason: "r" });

  assert.equal(response.status, 200);
  assert.equal(calls[0]?.notify, false);
});

test("without a notify field the signers are still told", async () => {
  for (const body of [undefined, {}, { reason: "r" }, { notify: true }]) {
    calls.length = 0;

    assert.equal((await voidWith(body)).status, 200);
    assert.equal(calls[0]?.notify, true);
  }
});

test("a notify value that is not true or false is refused and nothing is voided", async () => {
  for (const notify of ["false", "true", 0, 1, null, {}, []]) {
    const response = await voidWith({ notify });

    assert.equal(response.status, 400, JSON.stringify(notify));
    assert.equal(calls.length, 0);
  }
});

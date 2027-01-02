import assert from "node:assert/strict";
import { test } from "node:test";

import { showsPhoneBox } from "./envelope-detail-copy.ts";
import { createSavedPhone } from "./phone-box.ts";
import { wentByText } from "./services/pdf-finalize.ts";

test("typing the first number back is saved again", () => {
  const box = createSavedPhone("+14165550100");

  assert.equal(box.needsSave("+14165550100"), false);
  box.keep("+14165550199");
  assert.equal(box.needsSave("+14165550100"), true);

  const empty = createSavedPhone("");

  empty.keep("+14165550100");
  assert.equal(empty.needsSave(""), true);
});

test("an approver on a text or draft envelope has the number box", () => {
  const approver = { isOwnEnvelope: true, role: "approver" };

  for (const status of ["draft", "sent", "completed"]) {
    assert.equal(
      showsPhoneBox({ ...approver, delivery: "text", status }),
      true,
      status,
    );
  }

  assert.equal(
    showsPhoneBox({
      delivery: "embedded",
      isOwnEnvelope: true,
      status: "sent",
    }),
    false,
  );
  assert.equal(
    showsPhoneBox({ ...approver, delivery: "email", status: "sent" }),
    false,
  );
});

test("the certificate names the way the latest link went", () => {
  type Events = Parameters<typeof wentByText>[0];
  const events = (...list: [string, Record<string, string>?][]) =>
    list.map(([event, metadata]) => ({
      event,
      metadata: metadata ?? {},
    })) as unknown as Events;
  const byText = (list: Events) => wentByText(list, list);
  const text = { channel: "sms" };

  assert.equal(
    byText(events(["sent", { delivery: "text" }], ["signed"])),
    true,
  );
  assert.equal(
    byText(events(["sent"], ["reminded_manual", text], ["signed"])),
    true,
  );
  assert.equal(
    byText(
      events(
        ["sent"],
        ["reminded_manual", text],
        ["reminded_manual"],
        ["signed"],
      ),
    ),
    false,
  );
  // A correction replaces the texted link with an emailed one.
  assert.equal(
    byText(
      events(
        ["sent"],
        ["reminded_manual", text],
        ["signer_corrected"],
        ["signed"],
      ),
    ),
    false,
  );
  assert.equal(
    byText(events(["sent"], ["signed"], ["reminded_manual", text])),
    false,
  );
});

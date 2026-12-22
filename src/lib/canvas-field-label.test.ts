import assert from "node:assert/strict";
import test from "node:test";

import {
  getCanvasFieldLabel,
  getEmptySignatureFieldPrompt,
} from "./canvas-field-label.ts";

const sentence50a =
  "Initial here: you are responsible for parking tickets, tolls and fines during the rental (clause 50A).";

test("an initials box with a long sender sentence draws the short word on the form", () => {
  assert.equal(
    getCanvasFieldLabel({ label: sentence50a, type: "initials" }),
    "Initial",
  );
  assert.equal(
    getCanvasFieldLabel({
      label: "Sign here: you accept the Loss Damage Waiver terms in clause 14.",
      type: "signature",
    }),
    "Sign",
  );
});

test("a short sender label still reads at normal size, so it is drawn as is", () => {
  assert.equal(getCanvasFieldLabel({ label: " Witness ", type: "signature" }), "Witness");
  assert.equal(getCanvasFieldLabel({ label: null, type: "initials" }), "Initial");
  assert.equal(getCanvasFieldLabel({ label: "   ", type: "signature" }), "Sign");
});

test("an empty initials field says Tap to initial; a signature field Tap to sign", () => {
  assert.equal(getEmptySignatureFieldPrompt("initials"), "Tap to initial");
  assert.equal(getEmptySignatureFieldPrompt("signature"), "Tap to sign");
});

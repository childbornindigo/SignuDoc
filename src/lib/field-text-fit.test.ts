import assert from "node:assert/strict";
import test from "node:test";

import { fieldTextSize, fitFieldTextSize } from "./field-text-fit.ts";

test("a label with a smallest size is not shrunk by a very short box", () => {
  assert.equal(
    fieldTextSize({ byWidth: "20.00px", maxPixels: 12, minPixels: 9 }),
    "min(12px, max(9px, 70cqh), 20.00px)",
  );
  assert.equal(
    fitFieldTextSize("Sign", 12, 9),
    "min(12px, max(9px, 70cqh), 39.06cqw)",
  );
});

test("without a smallest size the text still scales with the box", () => {
  assert.equal(fitFieldTextSize("Sign", 12), "min(12px, 70cqh, 39.06cqw)");
});

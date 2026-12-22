import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkPin } from "./fetch-fwmd.mjs";

const repo = "johnml1135/Fieldworks-Markdown";

describe("the FieldWorks Markdown pin", () => {
  it("is one full commit", () => {
    const pin = JSON.parse(readFileSync(new URL("../fwmd.pin.json", import.meta.url), "utf8"));
    expect(checkPin(pin)).toBe(pin);
  });

  it("refuses a branch, a tag, a short sha or nothing", () => {
    for (const commit of ["main", "v0.2.0", "24f9a91", "24F9A91E".repeat(5), undefined])
      expect(() => checkPin({ repo, commit })).toThrow(/40-character/);
  });
});

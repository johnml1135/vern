import { describe, expect, it } from "vitest";
import { type LexiconDocument, stemsInForce, type ValidationState } from "../src/index.ts";

const doc = (...states: ValidationState[]) =>
  ({
    entries: states.map((state, i) => ({ id: `pgl_${i}`, state })),
  }) as unknown as LexiconDocument;

describe("stemsInForce (#592)", () => {
  it("counts the active entries, not the inactive or superseded ones", () => {
    expect(stemsInForce(undefined)).toBe(0);
    expect(stemsInForce(doc())).toBe(0);
    expect(
      stemsInForce(
        doc(
          "active",
          { inactive: { diagnostics: ["invalidShape"] } },
          { superseded: { officialEntryId: "e" } },
          "active",
        ),
      ),
    ).toBe(2);
  });
});

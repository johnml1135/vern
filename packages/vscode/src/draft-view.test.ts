import { describe, expect, it } from "vitest";
import { ignoredText } from "./draft-view.ts";

describe("the status line about runs whose language was not followed (#407)", () => {
  it("is absent with none and counts the runs with the script and the claim", () => {
    expect(ignoredText(undefined)).toBeUndefined();
    expect(ignoredText([])).toBeUndefined();
    expect(ignoredText([{ script: "Tamil", lang: "en-US", count: 1 }])).toBe(
      "1 run's language ignored: Tamil text marked en-US",
    );
    expect(
      ignoredText([
        { script: "Tamil", lang: "en-US", count: 2 },
        { script: "Arabic", lang: "fr-FR", count: 1 },
      ]),
    ).toBe("3 runs' language ignored: Tamil text marked en-US, Arabic text marked fr-FR");
  });
});

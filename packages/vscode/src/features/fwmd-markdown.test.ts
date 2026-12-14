import { describe, expect, test } from "vitest";
import { shouldBeFwmd } from "./fwmd-markdown.ts";

const doc = (languageId: string, text: string) => ({ languageId, getText: () => text });

describe("a .md file with fwmd: 1 is FWMD (R-L1-13)", () => {
  test("markdown with the marker becomes FWMD", () => {
    expect(shouldBeFwmd(doc("markdown", "---\nfwmd: 1\nvernacular: seh\n---\n\nText\n"))).toBe(
      true,
    );
  });
  test("markdown without the marker, another version's key, or the marker in the body does not", () => {
    expect(shouldBeFwmd(doc("markdown", "---\ntitle: x\n---\n\nText\n"))).toBe(false);
    expect(shouldBeFwmd(doc("markdown", "Text\n\nfwmd: 1\n"))).toBe(false);
    expect(shouldBeFwmd(doc("markdown", "---\nfwmd: 1\n"))).toBe(false);
  });
  test("a document already FWMD, or in another language, is left alone", () => {
    expect(shouldBeFwmd(doc("fwmd", "---\nfwmd: 1\n---\n"))).toBe(false);
    expect(shouldBeFwmd(doc("plaintext", "---\nfwmd: 1\n---\n"))).toBe(false);
  });
});

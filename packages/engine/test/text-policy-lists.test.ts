import { describe, expect, it } from "vitest";
import { editPolicyList, parseListDeltas, TextPolicyError } from "../src/index.ts";

const FORMAT = 'format = "pangloss-text-policy/v1"';
const head = `${FORMAT}\nlanguage = "ta"\n\n`;

describe("editPolicyList: joiners", () => {
  it("makes the file with an add delta, then adds a second value to it", () => {
    const one = editPolicyList(undefined, "ta", { list: "joiners", op: "add", value: "'" });
    expect(one).toBe(`${head}[segmentation.joiners]\nadd = ["'"]\n`);
    const two = editPolicyList(one, "ta", { list: "joiners", op: "add", value: "-" });
    expect(two).toBe(`${head}[segmentation.joiners]\nadd = ["'", "-"]\n`);
  });

  it("removing a value of the earlier list writes remove; removing one this file added drops it", () => {
    const rem = editPolicyList(undefined, "ta", { list: "joiners", op: "remove", value: "-" });
    expect(rem).toBe(`${head}[segmentation.joiners]\nremove = ["-"]\n`);
    const both = editPolicyList(rem, "ta", { list: "joiners", op: "add", value: "'" });
    expect(both).toBe(`${head}[segmentation.joiners]\nadd = ["'"]\nremove = ["-"]\n`);
    const back = editPolicyList(both, "ta", { list: "joiners", op: "remove", value: "'" });
    expect(back).toBe(rem);
    // Adding what this file removed takes the removal back; the file is then not needed.
    expect(editPolicyList(rem, "ta", { list: "joiners", op: "add", value: "-" })).toBeUndefined();
  });

  it("keeps comments, other tables and the next table's spacing", () => {
    const text = `# mine\n${head}[non_word_rules]\nurls = true # web\n\n[segmentation.joiners]\nadd = ["'"]\n\n[contact_languages.ordered]\nadd = ["en"]\n`;
    const out = editPolicyList(text, "ta", { list: "joiners", op: "add", value: "-" });
    expect(out).toBe(
      `# mine\n${head}[non_word_rules]\nurls = true # web\n\n[segmentation.joiners]\nadd = ["'", "-"]\n\n[contact_languages.ordered]\nadd = ["en"]\n`,
    );
    const gone = editPolicyList(text, "ta", { list: "joiners", op: "reset" });
    expect(gone).toBe(
      `# mine\n${head}[non_word_rules]\nurls = true # web\n\n[contact_languages.ordered]\nadd = ["en"]\n`,
    );
  });

  it("appends a table to a file that has none and keeps the file's line ends", () => {
    const text = `${FORMAT}\r\nlanguage = "ta"\r\n\r\n[non_word_rules]\r\nurls = true\r\n`;
    expect(editPolicyList(text, "ta", { list: "joiners", op: "add", value: "'" })).toBe(
      `${text}\r\n[segmentation.joiners]\r\nadd = ["'"]\r\n`,
    );
  });

  it("removes the file when the last delta goes, but not when other settings remain", () => {
    const only = `${head}[segmentation.joiners]\nadd = ["'"]\n`;
    expect(editPolicyList(only, "ta", { list: "joiners", op: "reset" })).toBeUndefined();
    const more = `${only}\n[non_word_rules]\nurls = true\n`;
    expect(editPolicyList(more, "ta", { list: "joiners", op: "reset" })).toBe(
      `${head.trimEnd()}\n\n[non_word_rules]\nurls = true\n`,
    );
  });

  it("refuses a list written another way, and invalid or foreign files, writing nothing", () => {
    const full = `${head}[segmentation]\njoiners = ["'"]\n`;
    const op = { list: "joiners", op: "add", value: "-" } as const;
    expect(() => editPolicyList(full, "ta", op)).toThrow(TextPolicyError);
    expect(() => editPolicyList(full, "ta", op)).toThrow(/does not edit/);
    expect(() =>
      editPolicyList(`${head}[segmentation]\njoiners = { add = ["'"] }\n`, "ta", op),
    ).toThrow(/does not edit/);
    expect(() =>
      editPolicyList(`${head}[segmentation.joiners]\nreplace = ["'"]\n`, "ta", op),
    ).toThrow(/does not edit/);
    expect(() => editPolicyList("not toml = =", "ta", op)).toThrow(TextPolicyError);
    expect(() => editPolicyList('format = "other"\n', "ta", op)).toThrow(TextPolicyError);
  });
});

describe("editPolicyList: other languages mixed in", () => {
  it("writes [contact_languages.ordered] add and remove", () => {
    const a = editPolicyList(undefined, "ta", { list: "contactLanguages", op: "add", value: "en" });
    expect(a).toBe(`${head}[contact_languages.ordered]\nadd = ["en"]\n`);
    const b = editPolicyList(a, "ta", { list: "contactLanguages", op: "remove", value: "fr" });
    expect(b).toBe(`${head}[contact_languages.ordered]\nadd = ["en"]\nremove = ["fr"]\n`);
  });
});

describe("editPolicyList: equivalent spellings", () => {
  const rule = { id: "saltillo", from: "ʼ", to: "'", note: "epenthetic glottal" };

  it("adds a rule with its note", () => {
    const out = editPolicyList(undefined, "ta", { list: "equivalences", op: "add", rule });
    expect(out).toBe(
      `${head}[normalization.equivalences]\nadd = [\n  { id = "saltillo", from = "ʼ", to = "'", note = "epenthetic glottal" },\n]\n`,
    );
    expect(parseListDeltas(out).equivalences).toEqual({ add: [rule], remove: [] });
  });

  it("adds a rule without a note, appends a second of the same id for PanGloss to refuse, and removes by id", () => {
    const a = editPolicyList(undefined, "ta", {
      list: "equivalences",
      op: "add",
      rule: { id: "x", from: "a", to: "b" },
    });
    expect(a).toContain('{ id = "x", from = "a", to = "b" },');
    expect(a).not.toContain("note");
    const b = editPolicyList(a, "ta", {
      list: "equivalences",
      op: "add",
      rule: { id: "x", from: "a", to: "c" },
    });
    expect(parseListDeltas(b).equivalences.add).toEqual([
      { id: "x", from: "a", to: "b" },
      { id: "x", from: "a", to: "c" },
    ]);
    // An id this file did not add is the earlier layer's: it goes in remove.
    const c = editPolicyList(b, "ta", { list: "equivalences", op: "remove", id: "old" });
    expect(c).toContain('remove = ["old"]');
    expect(parseListDeltas(c).equivalences.remove).toEqual(["old"]);
    const d = editPolicyList(c, "ta", { list: "equivalences", op: "remove", id: "x" });
    expect(parseListDeltas(d).equivalences).toEqual({ add: [], remove: ["old"] });
  });

  it("refuses a full rule array", () => {
    const text = `${head}[[normalization.equivalences]]\nid = "a"\nfrom = "x"\nto = "y"\n`;
    expect(parseListDeltas(text).equivalences.byHand).toBe(true);
    expect(() => editPolicyList(text, "ta", { list: "equivalences", op: "add", rule })).toThrow(
      /does not edit/,
    );
  });
});

describe("comments and odd values", () => {
  it("keeps comments inside the table under its header, and a header's own comment", () => {
    const text = `${head}[segmentation.joiners] # mine\n# why\nadd = ["'"]\n`;
    expect(editPolicyList(text, "ta", { list: "joiners", op: "add", value: "-" })).toBe(
      `${head}[segmentation.joiners] # mine\n# why\nadd = ["'", "-"]\n`,
    );
  });

  it("does not judge values: a non-text entry makes the list one Vern does not edit, for PanGloss to refuse", () => {
    const text = `${head}[segmentation.joiners]\nadd = [1]\n`;
    expect(parseListDeltas(text).joiners.byHand).toBe(true);
    expect(() => editPolicyList(text, "ta", { list: "joiners", op: "add", value: "-" })).toThrow(
      /does not edit/,
    );
  });
});

describe("parseListDeltas", () => {
  it("reads every delta and says which are written by hand", () => {
    const text = `${head}[segmentation.joiners]\nadd = ["'"]\n\n[contact_languages]\nordered = ["en"]\n`;
    const d = parseListDeltas(text);
    expect(d.joiners).toEqual({ add: ["'"], remove: [] });
    expect(d.contactLanguages.byHand).toBe(true);
    expect(parseListDeltas(undefined).equivalences).toEqual({ add: [], remove: [] });
  });
});

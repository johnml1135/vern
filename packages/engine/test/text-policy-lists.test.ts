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

  it("refuses a list written in an uneditable form, and invalid or foreign files, writing nothing", () => {
    const op = { list: "joiners", op: "add", value: "-" } as const;
    expect(() =>
      editPolicyList(`${head}[segmentation]\njoiners = { add = ["'"] }\n`, "ta", op),
    ).toThrow(/does not edit/);
    expect(() =>
      editPolicyList(`${head}[segmentation]\njoiners = { replace = ["'"] }\n`, "ta", op),
    ).toThrow(/does not edit/);
    expect(() =>
      editPolicyList(`${head}[segmentation.joiners]\nadd = ["'"]\nreplace = ["-"]\n`, "ta", op),
    ).toThrow(/does not edit/);
    expect(() => editPolicyList("not toml = =", "ta", op)).toThrow(TextPolicyError);
    expect(() => editPolicyList('format = "other"\n', "ta", op)).toThrow(TextPolicyError);
  });

  it("edits a full-array joiners list in place and keeps full-array form (#553)", () => {
    const full = `${head}[segmentation]\njoiners = ["'"] # keep\n`;
    const added = editPolicyList(full, "ta", { list: "joiners", op: "add", value: "-" });
    expect(added).toBe(`${head}[segmentation]\njoiners = ["'", "-"] # keep\n`);
    expect(parseListDeltas(added).joiners).toEqual({
      add: [],
      remove: [],
      replace: ["'", "-"],
      form: "array",
    });
    // Removing down to empty keeps `joiners = []` (does NOT delete the override).
    const one = editPolicyList(added, "ta", { list: "joiners", op: "remove", value: "'" });
    const empty = editPolicyList(one, "ta", { list: "joiners", op: "remove", value: "-" });
    expect(empty).toBe(`${head}[segmentation]\njoiners = [] # keep\n`);
    // Reset removes the key and empty section (and the bare file).
    expect(editPolicyList(empty, "ta", { list: "joiners", op: "reset" })).toBeUndefined();
  });

  it("edits a dotted-key full array and a multiline full array in place (#553)", () => {
    const dotted = `${FORMAT}\nlanguage = "ta"\ncontact_languages.ordered = ["en", "fr"]\n`;
    const updated = editPolicyList(dotted, "ta", {
      list: "contactLanguages",
      op: "replace",
      values: ["fr", "en"],
    });
    expect(updated).toBe(`${FORMAT}\nlanguage = "ta"\ncontact_languages.ordered = ["fr", "en"]\n`);
    expect(
      editPolicyList(updated, "ta", { list: "contactLanguages", op: "reset" }),
    ).toBeUndefined();

    const multi = `${head}[contact_languages]\n# spoken locally\nordered = [\n  "en", # English\n  "ta",\n]\n`;
    const reordered = editPolicyList(multi, "ta", {
      list: "contactLanguages",
      op: "replace",
      values: ["ta", "en"],
    });
    expect(reordered).toBe(
      `${head}[contact_languages]\n# spoken locally\nordered = ["ta", "en"]\n`,
    );
    expect(parseListDeltas(reordered).contactLanguages).toEqual({
      add: [],
      remove: [],
      replace: ["ta", "en"],
      form: "array",
    });
  });

  it("preserves sibling keys when resetting a full-array list in a shared section (#553)", () => {
    const text = `${head}[segmentation]\njoiners = ["'"]\nstrippable_edge_chars = ["\\""]\n`;
    expect(editPolicyList(text, "ta", { list: "joiners", op: "reset" })).toBe(
      `${head}[segmentation]\nstrippable_edge_chars = ["\\""]\n`,
    );
  });

  it("handles brackets and quotes inside string literals when rewriting a full array (#553)", () => {
    const tricky = `${head}[segmentation]\njoiners = ["]", "'"] # [comment]\n`;
    const next = editPolicyList(tricky, "ta", { list: "joiners", op: "add", value: "-" });
    expect(next).toBe(`${head}[segmentation]\njoiners = ["]", "'", "-"] # [comment]\n`);
  });

  it("edits a [segmentation.joiners] replace table in place (#553)", () => {
    const rep = `${head}[segmentation.joiners]\n# explicit\nreplace = ["'"]\n`;
    const added = editPolicyList(rep, "ta", { list: "joiners", op: "add", value: "-" });
    expect(added).toBe(`${head}[segmentation.joiners]\n# explicit\nreplace = ["'", "-"]\n`);
    expect(parseListDeltas(added).joiners.form).toBe("replace");
    const empty = editPolicyList(
      editPolicyList(added, "ta", { list: "joiners", op: "remove", value: "'" }),
      "ta",
      { list: "joiners", op: "remove", value: "-" },
    );
    expect(empty).toBe(`${head}[segmentation.joiners]\n# explicit\nreplace = []\n`);
  });
});

describe("editPolicyList: other languages mixed in", () => {
  it("writes [contact_languages.ordered] add and remove", () => {
    const a = editPolicyList(undefined, "ta", { list: "contactLanguages", op: "add", value: "en" });
    expect(a).toBe(`${head}[contact_languages.ordered]\nadd = ["en"]\n`);
    const b = editPolicyList(a, "ta", { list: "contactLanguages", op: "remove", value: "fr" });
    expect(b).toBe(`${head}[contact_languages.ordered]\nadd = ["en"]\nremove = ["fr"]\n`);
  });

  it("writes [contact_languages.ordered] replace when reordering from none or delta (#551)", () => {
    const fresh = editPolicyList(undefined, "ta", {
      list: "contactLanguages",
      op: "replace",
      values: ["fr", "en"],
    });
    expect(fresh).toBe(`${head}[contact_languages.ordered]\nreplace = ["fr", "en"]\n`);
    expect(parseListDeltas(fresh).contactLanguages).toEqual({
      add: [],
      remove: [],
      replace: ["fr", "en"],
      form: "replace",
    });
    const delta = `${head}[contact_languages.ordered]\n# team order\nadd = ["en"]\n`;
    const reordered = editPolicyList(delta, "ta", {
      list: "contactLanguages",
      op: "replace",
      values: ["en", "fr"],
    });
    expect(reordered).toBe(
      `${head}[contact_languages.ordered]\n# team order\nreplace = ["en", "fr"]\n`,
    );
  });

  it("keeps full-array form when reordering [contact_languages].ordered (#551, #553)", () => {
    const full = `${head}[contact_languages]\nordered = ["en", "ta", "fr"]\n`;
    const reordered = editPolicyList(full, "ta", {
      list: "contactLanguages",
      op: "replace",
      values: ["ta", "en", "fr"],
    });
    expect(reordered).toBe(`${head}[contact_languages]\nordered = ["ta", "en", "fr"]\n`);
    expect(parseListDeltas(reordered).contactLanguages).toEqual({
      add: [],
      remove: [],
      replace: ["ta", "en", "fr"],
      form: "array",
    });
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

  it("updates an equivalence in one write: remove+add for a lower-layer rule, in place for this file's add (#552)", () => {
    // Lower-layer rule (not in this file): writes remove + add with the same id in one write.
    const fromPack = editPolicyList(undefined, "ta", {
      list: "equivalences",
      op: "update",
      rule: { id: "saltillo", from: "ʼ", to: "ʔ", note: "updated" },
    });
    expect(fromPack).toBe(
      `${head}[normalization.equivalences]\nadd = [\n  { id = "saltillo", from = "ʼ", to = "ʔ", note = "updated" },\n]\nremove = ["saltillo"]\n`,
    );
    expect(parseListDeltas(fromPack).equivalences).toEqual({
      add: [{ id: "saltillo", from: "ʼ", to: "ʔ", note: "updated" }],
      remove: ["saltillo"],
    });

    // Updating it again replaces the entry in `add` in place while keeping `remove`.
    const again = editPolicyList(fromPack, "ta", {
      list: "equivalences",
      op: "update",
      rule: { id: "saltillo", from: "ʼ", to: "'", note: "" },
    });
    expect(parseListDeltas(again).equivalences).toEqual({
      add: [{ id: "saltillo", from: "ʼ", to: "'" }],
      remove: ["saltillo"],
    });

    // Updating a rule added only in this file replaces it in place without adding to `remove`.
    const own = editPolicyList(undefined, "ta", { list: "equivalences", op: "add", rule });
    const ownEdited = editPolicyList(own, "ta", {
      list: "equivalences",
      op: "update",
      rule: { id: "saltillo", from: "ʼ", to: "ʔ" },
    });
    expect(parseListDeltas(ownEdited).equivalences).toEqual({
      add: [{ id: "saltillo", from: "ʼ", to: "ʔ" }],
      remove: [],
    });
  });

  it("edits [[normalization.equivalences]] blocks in place, keeping comments and form (#552, #553)", () => {
    const text = `${head}[[normalization.equivalences]]\n# keep this note\nid = "a"\nfrom = "x"\nto = "y"\n\n[[normalization.equivalences]]\nid = "b"\nfrom = "p"\nto = "q"\n`;
    expect(parseListDeltas(text).equivalences).toEqual({
      add: [],
      remove: [],
      replace: [
        { id: "a", from: "x", to: "y" },
        { id: "b", from: "p", to: "q" },
      ],
      form: "tables",
    });

    const edited = editPolicyList(text, "ta", {
      list: "equivalences",
      op: "update",
      rule: { id: "a", from: "x", to: "z", note: "changed" },
    });
    expect(edited).toContain('# keep this note\nid = "a"\nfrom = "x"\nto = "z"\nnote = "changed"');
    expect(edited).toContain('[[normalization.equivalences]]\nid = "b"\nfrom = "p"\nto = "q"');

    const added = editPolicyList(edited, "ta", { list: "equivalences", op: "add", rule });
    expect(parseListDeltas(added).equivalences.form).toBe("tables");
    expect(parseListDeltas(added).equivalences.replace).toHaveLength(3);

    const dropped = editPolicyList(added, "ta", { list: "equivalences", op: "remove", id: "b" });
    expect(parseListDeltas(dropped).equivalences.replace?.map((r) => r.id)).toEqual([
      "a",
      "saltillo",
    ]);

    // Removing all rules writes `equivalences = []` (valid empty full list in TOML).
    const oneLeft = editPolicyList(dropped, "ta", {
      list: "equivalences",
      op: "remove",
      id: "saltillo",
    });
    const emptied = editPolicyList(oneLeft, "ta", { list: "equivalences", op: "remove", id: "a" });
    expect(emptied).toBe(`${head}[normalization]\nequivalences = []\n`);
    expect(parseListDeltas(emptied).equivalences).toEqual({
      add: [],
      remove: [],
      replace: [],
      form: "array",
    });
    expect(editPolicyList(emptied, "ta", { list: "equivalences", op: "reset" })).toBeUndefined();
  });

  it("writes equivalences = [] inside existing [normalization] section without duplicating header (#553)", () => {
    const text = `${head}[normalization]\nunicode = "nfc"\n\n[[normalization.equivalences]]\nid = "a"\nfrom = "x"\nto = "y"\n`;
    const emptied = editPolicyList(text, "ta", { list: "equivalences", op: "remove", id: "a" });
    expect(emptied).toBe(`${head}[normalization]\nunicode = "nfc"\nequivalences = []\n`);
  });

  it("edits [normalization].equivalences inline array and replace table in place (#552, #553)", () => {
    const arr = `${head}[normalization]\nequivalences = [{ id = "a", from = "x", to = "y" }]\n`;
    const updated = editPolicyList(arr, "ta", {
      list: "equivalences",
      op: "update",
      rule: { id: "a", from: "x", to: "z" },
    });
    expect(parseListDeltas(updated).equivalences).toEqual({
      add: [],
      remove: [],
      replace: [{ id: "a", from: "x", to: "z" }],
      form: "array",
    });
    const added = editPolicyList(updated, "ta", { list: "equivalences", op: "add", rule });
    expect(parseListDeltas(added).equivalences.form).toBe("array");
    expect(parseListDeltas(added).equivalences.replace).toHaveLength(2);

    const rep = `${head}[normalization.equivalences]\nreplace = [\n  { id = "a", from = "x", to = "y" },\n]\n`;
    const repUpdated = editPolicyList(rep, "ta", {
      list: "equivalences",
      op: "update",
      rule: { id: "a", from: "x", to: "z", note: "n" },
    });
    expect(parseListDeltas(repUpdated).equivalences).toEqual({
      add: [],
      remove: [],
      replace: [{ id: "a", from: "x", to: "z", note: "n" }],
      form: "replace",
    });
  });

  it("handles empty note consistently across add, update, and full-array forms", () => {
    const arr = `${head}[normalization]\nequivalences = [{ id = "a", from = "x", to = "y", note = "" }, { id = "b", from = "p", to = "q" }]\n`;
    expect(parseListDeltas(arr).equivalences.replace).toEqual([
      { id: "a", from: "x", to: "y" },
      { id: "b", from: "p", to: "q" },
    ]);
    const editedB = editPolicyList(arr, "ta", {
      list: "equivalences",
      op: "update",
      rule: { id: "b", from: "p", to: "r" },
    });
    expect(parseListDeltas(editedB).equivalences.replace).toEqual([
      { id: "a", from: "x", to: "y" },
      { id: "b", from: "p", to: "r" },
    ]);

    const addedEmpty = editPolicyList(undefined, "ta", {
      list: "equivalences",
      op: "add",
      rule: { id: "a", from: "x", to: "y", note: "" },
    });
    expect(parseListDeltas(addedEmpty).equivalences.add).toEqual([{ id: "a", from: "x", to: "y" }]);

    const deltaWithEmpty = `${head}[normalization.equivalences]\nadd = [\n  { id = "a", from = "x", to = "y", note = "" },\n]\n`;
    const addedSecond = editPolicyList(deltaWithEmpty, "ta", {
      list: "equivalences",
      op: "add",
      rule: { id: "b", from: "p", to: "q", note: "" },
    });
    expect(parseListDeltas(addedSecond).equivalences.add).toEqual([
      { id: "a", from: "x", to: "y" },
      { id: "b", from: "p", to: "q" },
    ]);
  });

  it("marks [normalization.equivalences] mixed with [[normalization.equivalences.add]] as byHand", () => {
    const mixed = `${head}[normalization.equivalences]\nremove = ["old"]\n\n[[normalization.equivalences.add]]\nid = "a"\nfrom = "x"\nto = "y"\n`;
    expect(parseListDeltas(mixed).equivalences.byHand).toBe(true);
    expect(() =>
      editPolicyList(mixed, "ta", {
        list: "equivalences",
        op: "add",
        rule: { id: "b", from: "p", to: "q" },
      }),
    ).toThrow(/does not edit/);
  });

  it("keeps a standalone comment above the next [[normalization.equivalences]] block when removing the earlier one", () => {
    const text = `${head}[[normalization.equivalences]]\nid = "a"\nfrom = "x"\nto = "y"\n\n# comment for b\n[[normalization.equivalences]]\nid = "b"\nfrom = "p"\nto = "q"\n`;
    const out = editPolicyList(text, "ta", { list: "equivalences", op: "remove", id: "a" });
    expect(out).toBe(
      `${head}# comment for b\n[[normalization.equivalences]]\nid = "b"\nfrom = "p"\nto = "q"\n`,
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
  it("reads deltas, full arrays, replace tables, and marks uneditable forms by hand", () => {
    const text = `${head}[segmentation.joiners]\nadd = ["'"]\n\n[contact_languages]\nordered = ["en"]\n\n[normalization]\nequivalences = { add = [] }\n`;
    const d = parseListDeltas(text);
    expect(d.joiners).toEqual({ add: ["'"], remove: [] });
    expect(d.contactLanguages).toEqual({ add: [], remove: [], replace: ["en"], form: "array" });
    expect(d.equivalences.byHand).toBe(true);
    expect(parseListDeltas(undefined).equivalences).toEqual({ add: [], remove: [] });
  });
});

import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openProject, ProjectIndex } from "@vern/fieldworks";
import { afterEach, describe, expect, test } from "vitest";
import type {
  ClassChoice,
  ClassSignature,
  LexiconDocument,
  SuppliedEntry,
} from "../src/roots/index.ts";
import {
  addRoot,
  checkAgainstProject,
  classPickerFromCatalog,
  classPickerFromIndex,
  classText,
  emptyDocument,
  encodeSignature,
  fieldWorksLocationProblem,
  guidFromEntryId,
  newEntryId,
  parseLexiconDocument,
  posFeature,
  posSignature,
  readRoots,
  reconcile,
  removeRoot,
  removeRootInFile,
  restoreRoot,
  restoreRootInFile,
  rootsPath,
  rootsRevision,
  serializeLexiconDocument,
  toWire,
  updateRoot,
  updateRootInFile,
  validateLexiconDocument,
  writeRoots,
} from "../src/roots/index.ts";
import type { ClassInfo } from "../src/types.ts";

// biome-ignore lint/suspicious/noExplicitAny: tests poke a raw JSON document at any depth
type Raw = any;

const demoDir = join(import.meta.dirname, "../../fieldworks/test/fixtures/Demo");
const NOUN = "10000000-0000-0000-0000-000000000001";
const VERB = "10000000-0000-0000-0000-000000000002";

const made: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "vern-roots-"));
  made.push(d);
  return d;
};
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});
/** The value of an ok Result; throws so a failed one fails the test with its error. */
function must<T>(r: { ok: true; value: T } | { ok: false; error: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value;
}
const pathOf = (ws: string, lang: string) => must(rootsPath(ws, lang));
const revOf = (ws: string, lang: string) => must(rootsRevision(ws, lang));
const sig = (pos: string, label = pos): ClassSignature => posSignature({ id: pos, label }, 1);

function doc(over: Partial<LexiconDocument> = {}): LexiconDocument {
  const s = sig(NOUN, "Noun");
  const d = emptyDocument("Demo", "fp1", "en");
  const r = addRoot(
    d,
    { stem: "kitab", gloss: "book", signatures: [s] },
    { now: "2026-12-08 10:00:00.000" },
  );
  if (!r.ok) throw new Error(r.error.message);
  return { ...r.value.document, ...over };
}

const MISSING = { expectedRevision: "missing" };
const D = doc();

describe("document validation", () => {
  test("round trips through text", () => {
    const d = doc();
    const back = parseLexiconDocument(serializeLexiconDocument(d));
    expect(back.ok && back.value).toEqual(d);
  });

  test("entry has the PanGloss shape", () => {
    const e = D.entries[0];
    if (!e) throw new Error("no entry");
    expect(e.id).toMatch(/^pgl_[A-Za-z0-9_-]{22}$/);
    expect(e).toMatchObject({
      stem: "kitab",
      gloss: "book",
      authority: "supplied",
      state: "active",
    });
    expect(e.signatures).toEqual([sig(NOUN, "Noun").id]);
    expect(e.dateCreated).toBe("2026-12-08 10:00:00.000");
  });

  test.each([
    ["bad json", "{", "invalid_json"],
    ["wrong schema", JSON.stringify({ ...doc(), schemaVersion: 3 }), "unsupported_schema"],
    ["a v1 file", JSON.stringify({ ...doc(), schemaVersion: 1 }), "unsupported_schema"],
    [
      "empty stem",
      JSON.stringify({ ...D, entries: [{ ...D.entries[0], stem: "" }] }),
      "invalid_stem",
    ],
    [
      "no signatures",
      JSON.stringify({ ...D, entries: [{ ...D.entries[0], signatures: [] }] }),
      "invalid_signatures",
    ],
    ["unmapped signature", JSON.stringify({ ...D, signatures: [] }), "missing_signature_mapping"],
    [
      "gloss without language",
      JSON.stringify({ ...D, glossLanguage: null }),
      "gloss_language_required",
    ],
    [
      "duplicate id",
      JSON.stringify({ ...D, entries: [D.entries[0], D.entries[0]] }),
      "duplicate_entry_id",
    ],
    [
      "bad entry id",
      JSON.stringify({ ...D, entries: [{ ...D.entries[0], id: "x" }] }),
      "invalid_entry_id",
    ],
    [
      "bad signature id",
      JSON.stringify({ ...D, entries: [{ ...D.entries[0], signatures: ["sig_x"] }] }),
      "invalid_signature_id",
    ],
    [
      "bad date",
      JSON.stringify({ ...D, entries: [{ ...D.entries[0], dateCreated: "yesterday" }] }),
      "invalid_date",
    ],
  ])("rejects %s", (_n, text, code) => {
    const r = parseLexiconDocument(text);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe(code);
  });

  test("a v1 file is refused with a message to recreate it, and is never rewritten", () => {
    const r = parseLexiconDocument(JSON.stringify({ ...doc(), schemaVersion: 1 }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/schema version 1.*recreate/i);
  });

  test("schemaVersion 2 writes camelCase signature keys and no snake_case keys", () => {
    const text = serializeLexiconDocument(doc());
    expect(JSON.parse(text).schemaVersion).toBe(2);
    expect(text).toContain('"canonicalEncoding"');
    expect(text).toContain('"entryCount"');
    expect(text).not.toMatch(/"[a-z]+_[a-z_]+"\s*:/);
  });

  test("addRoot refuses empty stem, no class, gloss without language", () => {
    const d = emptyDocument("Demo", "fp1", null);
    const s = sig(NOUN);
    const code = (r: ReturnType<typeof addRoot>) => (r.ok ? "ok" : r.error.code);
    expect(code(addRoot(d, { stem: " ", gloss: "", signatures: [s] }))).toBe("invalid_stem");
    expect(code(addRoot(d, { stem: "a", gloss: "", signatures: [] }))).toBe("invalid_signatures");
    expect(code(addRoot(d, { stem: "a", gloss: "x", signatures: [s] }))).toBe(
      "gloss_language_required",
    );
    expect(code(addRoot(d, { stem: "a", gloss: "", signatures: [s] }))).toBe("ok");
  });
});

describe("stable ordering", () => {
  test("entries and signatures sort by id; output is independent of insertion order", () => {
    const sN = sig(NOUN, "Noun");
    const sV = sig(VERB, "Verb");
    let a = emptyDocument("Demo", "fp1", "en");
    let b = emptyDocument("Demo", "fp1", "en");
    const mk = (stem: string, s: ClassSignature, n: number) => ({
      stem,
      gloss: "",
      signatures: [s],
      id: newEntryId(() => new Uint8Array(16).fill(n)),
    });
    const items = [mk("x", sN, 3), mk("y", sV, 1), mk("z", sN, 2)];
    const add = (d: LexiconDocument, i: ReturnType<typeof mk>) => {
      const r = addRoot(d, i, { now: "2026-12-08 10:00:00.000" });
      if (!r.ok) throw new Error(r.error.message);
      return r.value.document;
    };
    for (const i of items) a = add(a, i);
    for (const i of [...items].reverse()) b = add(b, i);
    expect(serializeLexiconDocument(a)).toBe(serializeLexiconDocument(b));
    expect(a.entries.map((e) => e.id)).toEqual([...a.entries.map((e) => e.id)].sort());
    expect(a.signatures.map((s) => s.id)).toEqual([...a.signatures.map((s) => s.id)].sort());
    expect(serializeLexiconDocument(a).endsWith("}\n")).toBe(true);
  });

  test("entry id maps to a .NET GUID string", () => {
    const id = newEntryId(() => Uint8Array.from({ length: 16 }, (_, i) => i));
    expect(guidFromEntryId(id)).toBe("00010203-0405-0607-0809-0a0b0c0d0e0f");
  });
});

describe("read and write", () => {
  test("path is .pangloss/roots.<lang>.json", () => {
    expect(pathOf("/w", "swh")).toBe(join("/w", ".pangloss", "roots.swh.json"));
    expect(rootsPath("/w", "../x")).toMatchObject({ ok: false, error: { code: "bad_language" } });
  });

  test("missing file reads as undefined; write then read round trips; no temp file left", () => {
    const ws = tmp();
    expect(readRoots(ws, "xx")).toEqual({ ok: true, value: undefined });
    const d = doc();
    expect(writeRoots(ws, "xx", d, MISSING)).toEqual({ ok: true, value: pathOf(ws, "xx") });
    expect(readRoots(ws, "xx")).toEqual({ ok: true, value: d });
    expect(readdirSync(join(ws, ".pangloss"))).toEqual(["roots.xx.json"]);
  });

  test("an invalid document is not written and an existing file is kept", () => {
    const ws = tmp();
    const d = doc();
    writeRoots(ws, "xx", d, MISSING);
    const before = readFileSync(pathOf(ws, "xx"), "utf8");
    const bad = { ...d, entries: [{ ...(d.entries[0] as SuppliedEntry), stem: "" }] };
    expect(writeRoots(ws, "xx", bad, { expectedRevision: revOf(ws, "xx") }).ok).toBe(false);
    expect(readFileSync(pathOf(ws, "xx"), "utf8")).toBe(before);
  });

  test("a corrupt file is an error value, not a throw", () => {
    const ws = tmp();
    mkdirSync(join(ws, ".pangloss"));
    writeFileSync(pathOf(ws, "xx"), "nope");
    const r = readRoots(ws, "xx");
    expect(r.ok).toBe(false);
  });
});

describe("reconcile", () => {
  const catalog = (sigs: ClassSignature[], fingerprint = "fp1") => ({
    grammarName: "Demo",
    fingerprint,
    signatures: sigs,
  });

  test("exact match: every entry active", () => {
    const r = reconcile(doc(), catalog([sig(NOUN, "Noun")]));
    expect(r).toMatchObject({ ok: true, value: { exactMatch: true, inactive: [], active: 1 } });
  });

  test("a vanished class makes the entry inactive and names the missing signature", () => {
    const d = doc();
    const r = reconcile(d, catalog([sig(VERB, "Verb")], "fp2"));
    if (!r.ok) throw new Error("expected ok");
    expect(r.value.exactMatch).toBe(false);
    expect(r.value.active).toBe(0);
    expect(r.value.inactive).toEqual([
      {
        id: (d.entries[0] as SuppliedEntry).id,
        stem: "kitab",
        missingSignatures: [{ id: sig(NOUN).id, label: "Noun" }],
      },
    ]);
  });

  test("one missing class makes the entry inactive, as in PanGloss's import", () => {
    const a = addRoot(emptyDocument("Demo", "fp1", null), {
      stem: "a",
      gloss: "",
      signatures: [sig(NOUN, "Noun"), sig(VERB, "Verb")],
    });
    if (!a.ok) throw new Error();
    const r = reconcile(a.value.document, catalog([sig(VERB, "Verb")]));
    expect(r).toMatchObject({
      ok: true,
      value: { active: 0, inactive: [{ stem: "a", missingSignatures: [{ label: "Noun" }] }] },
    });
  });

  test("another grammar's document is a hard stop", () => {
    const r = reconcile(doc(), { ...catalog([]), grammarName: "Other" });
    expect(r).toMatchObject({ ok: false, error: { code: "grammar_name_mismatch" } });
  });
});

describe("class picker", () => {
  test("from the FieldWorks index: stem parts of speech with counts, sorted", async () => {
    const root = tmp();
    const { cpSync } = await import("node:fs");
    cpSync(demoDir, join(root, "Demo"), { recursive: true });
    cpSync(join(root, "Demo", "Demo.fwdata.xml"), join(root, "Demo", "Demo.fwdata"));
    const h = await openProject(join(root, "Demo", "Demo.fwdata"), { cacheDir: join(root, "c") });
    const ix = await ProjectIndex.build(h.cachedPath);
    const items = classPickerFromIndex(ix, "en");
    expect(items.map((i) => [i.signature.pos?.id, i.label, i.entryCount])).toEqual([
      [NOUN, "Noun", 1],
      [VERB, "Verb", 1],
    ]);
    expect(items.every((i) => !i.checkedAgainstGrammar)).toBe(true);
    expect(items[0]?.signature.id).toBe(posSignature({ id: NOUN, label: "Noun" }, 1).id);
  });

  test("from a grammar catalog: label is POS plus features and MPR", () => {
    const s: ClassSignature = {
      ...sig(NOUN, "Noun"),
      mpr: [{ id: "m1", label: "class-1" }],
    };
    const items = classPickerFromCatalog([s]);
    expect(items[0]).toMatchObject({
      label: "Noun [class-1]",
      signature: s,
      checkedAgainstGrammar: true,
    });
  });

  test("from a grammar catalog with PanGloss's classInfo: the label is its name and the roots are up to three sample roots, never an id", () => {
    const s: ClassSignature = { ...sig(NOUN, "Noun"), mpr: [{ id: "m1", label: "class-1" }] };
    const [one] = classPickerFromCatalog([s], {
      [s.id]: {
        name: "class 9/10",
        parts: [{ kind: "inflectionClass", id: "ic9", name: "class 9/10" }],
        sampleRoots: ["nyumba", "ndege", "mbwa"],
      },
    });
    expect(one).toMatchObject({ label: "class 9/10", sampleRoots: ["nyumba", "ndege", "mbwa"] });
    expect(classText(one as ClassChoice)).toBe("class 9/10 (e.g. nyumba, ndege, mbwa)");
    expect(classText(one as ClassChoice)).not.toMatch(/sig_/);
    // A class with no roots reads as its name alone.
    const [bare] = classPickerFromCatalog([s]);
    expect(classText(bare as ClassChoice)).toBe("Noun [class-1]");
  });

  test("classes that share a part of speech lead with what sets them apart, roots second (#398)", () => {
    const noun = (
      id: string,
      extra: Partial<ClassSignature>,
      entryCount: number,
    ): ClassSignature => ({
      ...sig(NOUN, "n"),
      id,
      entryCount,
      ...extra,
    });
    const pos = (id: string) => ({ id, kind: "pos" as const, name: "n" });
    const info = (roots: string[], parts: ClassInfo["parts"] = [pos("posN")]): ClassInfo => ({
      name: "n",
      parts,
      sampleRoots: roots,
    });
    const a = noun("sig_a", { mpr: [{ id: "m1", label: "animate" }] }, 5);
    const b = noun("sig_b", {}, 9);
    const c = noun("sig_c", {}, 2);
    const ic: ClassSignature = noun("sig_d", {}, 4);
    const items = classPickerFromCatalog([a, b, c, ic], {
      sig_a: info(["amma", "appa"]),
      sig_b: info(["maram", "pul"]),
      sig_c: info(["kal"], [pos("posN"), { kind: "ruleFeature", id: "rf1", name: "human" }]),
      sig_d: {
        name: "class 3",
        parts: [{ kind: "inflectionClass", id: "ic3", name: "class 3" }],
        sampleRoots: ["x"],
      },
    });
    const text = Object.fromEntries(items.map((i) => [i.signature.id, classText(i)]));
    expect(text.sig_a).toBe("n [animate] (e.g. amma, appa)");
    expect(text.sig_c).toBe("n [human] (e.g. kal)");
    expect(text.sig_d).toBe("class 3 (e.g. x)");
    // The bare part of speech has nothing to add: its line is the part of speech and its roots.
    expect(text.sig_b).toBe("n (e.g. maram, pul)");
    // Two lines that read alike say how many entries each has.
    const twins = classPickerFromCatalog([b, noun("sig_e", {}, 1)], {
      sig_b: info(["maram"]),
      sig_e: info(["pul"]),
    });
    expect(twins.map(classText).sort()).toEqual([
      "n, 1 entry (e.g. pul)",
      "n, 9 entries (e.g. maram)",
    ]);
  });

  test("posSignature carries the __pos__ feature as PanGloss encodes a POS-only class", () => {
    // supplied-lexicon-binding.json (PanGloss tools/fixtures): fragments.signature
    const p = posSignature({ id: "posN", label: "Noun" }, 1);
    expect(p.canonicalEncoding).toBe(
      '{"pos":"posN","features":[{"id":"__pos__","symbolic":["posN"]}],"mpr":[]}',
    );
    expect(p.features).toEqual([
      {
        feature: { id: "__pos__", label: "partsOfSpeech" },
        value: { symbolic: [{ id: "posN", label: "Noun" }] },
      },
    ]);
    expect(p.id).toMatch(/^sig_[0-9a-f]{64}$/);
  });
});

function validateRoundTrip(s: ClassSignature): boolean {
  const r = addRoot(emptyDocument("G", "fp", null), { stem: "x", gloss: "", signatures: [s] });
  if (!r.ok) return false;
  const back = parseLexiconDocument(serializeLexiconDocument(r.value.document));
  return back.ok && JSON.stringify(back.value.signatures) === JSON.stringify([s]);
}

describe("PanGloss vector", () => {
  // From pg-lexicon tests/class_catalog.rs at v0.39.21 (`canonicalEncoding_and_signature_id_are_golden`).
  const encoding =
    '{"pos":"posN","features":[{"id":"__pos__","symbolic":["posN"]}],"mpr":["mprA"]}';
  const id = "sig_2db1c5e06e900a88b0f2440b82a04be8172f36de6b32f25ad4fe64471c2c1f4c";
  const pgSig: ClassSignature = {
    id,
    pos: { id: "posN", label: "noun" },
    features: [
      {
        feature: { id: "__pos__", label: "pos" },
        value: { symbolic: [{ id: "posN", label: "noun" }] },
      },
    ],
    mpr: [{ id: "mprA", label: "same" }],
    canonicalEncoding: encoding,
    entryCount: 1,
  };

  test("encodeSignature reproduces the PanGloss encoding and id from the authored parts", () => {
    const made = posSignature({ id: "posN", label: "noun" }, 1, [{ id: "mprA", label: "same" }]);
    expect(made.canonicalEncoding).toBe(encoding);
    expect(made.id).toBe(id);
    expect(made).toEqual({
      ...pgSig,
      features: [{ ...pgSig.features[0], feature: { id: "__pos__", label: "partsOfSpeech" } }],
    });
  });

  test("encodeSignature sorts rows and values by id, nests complex features, and encodes no POS as null", () => {
    const r = (x: string) => ({ id: x, label: x.toUpperCase() });
    const a = encodeSignature({
      pos: null,
      features: [
        { feature: r("b"), value: { symbolic: [r("y"), r("x")] } },
        {
          feature: r("a"),
          value: { complex: [{ feature: r("d"), value: { symbolic: [r("v")] } }] },
        },
      ],
      mpr: [r("m2"), r("m1")],
      entryCount: 2,
    });
    expect(a.canonicalEncoding).toBe(
      '{"pos":null,"features":[{"id":"a","complex":[{"id":"d","symbolic":["v"]}]},{"id":"b","symbolic":["x","y"]}],"mpr":["m1","m2"]}',
    );
    expect(a.mpr.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(a.id).toBe(`sig_${createHash("sha256").update(a.canonicalEncoding).digest("hex")}`);
    expect(validateRoundTrip(a)).toBe(true);
  });

  test("a POS-only class encodes the same through posSignature and encodeSignature", () => {
    const pos = { id: "p", label: "p" };
    expect(encodeSignature({ pos, features: [posFeature(pos)], mpr: [], entryCount: 1 })).toEqual(
      sig("p"),
    );
  });

  test("the id is sha256 of the canonical encoding", () => {
    expect(`sig_${createHash("sha256").update(encoding).digest("hex")}`).toBe(id);
  });

  test("a document carrying a feature and MPR signature validates and round trips", () => {
    const r = addRoot(emptyDocument("G", "fp", null), {
      stem: "x",
      gloss: "",
      signatures: [pgSig],
    });
    if (!r.ok) throw new Error(r.error.message);
    const back = parseLexiconDocument(serializeLexiconDocument(r.value.document));
    expect(back.ok && back.value.signatures).toEqual([pgSig]);
  });
});

describe("workspace guard and revision", () => {
  test("a FieldWorks location is refused", () => {
    const ws = tmp();
    expect(fieldWorksLocationProblem("/mnt/c/ProgramData/SIL/FieldWorks/Projects/X")).toBeDefined();
    expect(
      fieldWorksLocationProblem("C:\\ProgramData\\SIL\\FieldWorks\\Projects\\X"),
    ).toBeDefined();
    expect(fieldWorksLocationProblem(ws)).toBeUndefined();
    expect(fieldWorksLocationProblem(ws, join(ws, "P.fwdata"))).toBeDefined();
    writeFileSync(join(ws, "P.fwdata"), "<x/>");
    expect(fieldWorksLocationProblem(ws)).toBeDefined();
    const r = writeRoots(ws, "xx", doc(), MISSING);
    expect(r).toMatchObject({ ok: false, error: { code: "fieldworks_location" } });
    expect(existsSync(join(ws, ".pangloss"))).toBe(false);
  });

  test("a write after the file changed is refused and keeps the other edit", () => {
    const ws = tmp();
    writeRoots(ws, "xx", doc(), MISSING);
    const rev = revOf(ws, "xx");
    const other = emptyDocument("Demo", "fp1", "en");
    writeRoots(ws, "xx", other, { expectedRevision: rev }); // another writer
    const r = writeRoots(ws, "xx", doc(), { expectedRevision: rev });
    expect(r).toMatchObject({ ok: false, error: { code: "revision_conflict" } });
    expect(readRoots(ws, "xx")).toEqual({ ok: true, value: other });
    expect(writeRoots(ws, "xx", doc(), { expectedRevision: revOf(ws, "xx") }).ok).toBe(true);
  });

  test("a missing file has the revision 'missing'", () => {
    const ws = tmp();
    expect(revOf(ws, "xx")).toBe("missing");
    expect(writeRoots(ws, "xx", doc(), { expectedRevision: "missing" }).ok).toBe(true);
  });
});

describe("revision is required and re-checked at the rename", () => {
  test("a write between the check and the rename is refused and the other edit survives", () => {
    const ws = tmp();
    writeRoots(ws, "xx", doc(), MISSING);
    const rev = revOf(ws, "xx");
    const other = emptyDocument("Demo", "fp9", "en");
    const r = writeRoots(ws, "xx", doc(), {
      expectedRevision: rev,
      beforeRename: () => {
        writeFileSync(pathOf(ws, "xx"), serializeLexiconDocument(other));
      },
    });
    expect(r).toMatchObject({ ok: false, error: { code: "revision_conflict" } });
    expect(readRoots(ws, "xx")).toEqual({ ok: true, value: other });
    expect(readdirSync(join(ws, ".pangloss"))).toEqual(["roots.xx.json"]);
  });

  test("expectedRevision cannot be omitted", () => {
    const ws = tmp();
    // @ts-expect-error expectedRevision is required
    const r = writeRoots(ws, "xx", doc(), {});
    expect(r).toMatchObject({ ok: false, error: { code: "revision_required" } });
    expect(existsSync(join(ws, ".pangloss"))).toBe(false);
  });
});

describe("FieldWorks guard depth", () => {
  test("a symlink into a FieldWorks projects folder is refused", () => {
    const base = tmp();
    const target = join(base, "ProgramData", "SIL", "FieldWorks", "Projects", "P");
    mkdirSync(target, { recursive: true });
    const link = join(base, "innocent");
    symlinkSync(target, link);
    expect(fieldWorksLocationProblem(link)).toBeDefined();
    expect(writeRoots(link, "xx", doc(), MISSING)).toMatchObject({
      ok: false,
      error: { code: "fieldworks_location" },
    });
    expect(readdirSync(target)).toEqual([]);
  });

  test("a symlink to the open project's folder is refused, as is a subfolder of it", () => {
    const base = tmp();
    const proj = join(base, "elsewhere", "P");
    mkdirSync(join(proj, "sub", "deeper"), { recursive: true });
    const fw = join(proj, "P.fwdata");
    const link = join(base, "ws");
    symlinkSync(proj, link);
    expect(fieldWorksLocationProblem(link, fw)).toBeDefined();
    expect(fieldWorksLocationProblem(join(proj, "sub"), fw)).toBeDefined();
    expect(fieldWorksLocationProblem(join(proj, "sub", "deeper", "new"), fw)).toBeDefined();
    expect(fieldWorksLocationProblem(join(base, "elsewhere", "P2"), fw)).toBeUndefined();
  });

  test("a .fwdata in the folder, or a <Name>/<Name>.fwdata project above it, is refused; stray copies elsewhere are not", () => {
    const ws = tmp();
    expect(fieldWorksLocationProblem(ws)).toBeUndefined();
    writeFileSync(join(ws, "P.fwdata"), "<x/>");
    expect(fieldWorksLocationProblem(ws)).toBeDefined();

    const base = tmp();
    const sub = join(base, "Proj", "LinkedFiles", "x");
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(base, "Proj", "Proj.fwdata"), "<x/>");
    expect(fieldWorksLocationProblem(sub)).toBeDefined();

    // A stray copy in a parent, a sibling, or a nested folder does not block a workspace.
    const home = tmp();
    const work = join(home, "work", "ws");
    mkdirSync(join(work, "deep", "er"), { recursive: true });
    writeFileSync(join(home, "Demo.fwdata"), "<x/>");
    writeFileSync(join(work, "deep", "er", "Demo.fwdata"), "<x/>");
    expect(fieldWorksLocationProblem(work)).toBeUndefined();
  });

  test("a child folder named ..x is inside the project folder", () => {
    const base = tmp();
    const proj = join(base, "P");
    mkdirSync(join(proj, "..x"), { recursive: true });
    expect(fieldWorksLocationProblem(join(proj, "..x"), join(proj, "P.fwdata"))).toBeDefined();
  });

  test("rootsRevision of a vanished file is 'missing', not a throw", () => {
    const ws = tmp();
    expect(revOf(ws, "xx")).toBe("missing");
  });
});

describe("the roots store never throws", () => {
  test("a bad language tag is an error value from every entry point", () => {
    const ws = tmp();
    expect(rootsPath(ws, "../x")).toMatchObject({ ok: false, error: { code: "bad_language" } });
    expect(rootsRevision(ws, "../x")).toMatchObject({ ok: false, error: { code: "bad_language" } });
    expect(readRoots(ws, "../x")).toMatchObject({ ok: false, error: { code: "bad_language" } });
    expect(writeRoots(ws, "../x", doc(), MISSING)).toMatchObject({
      ok: false,
      error: { code: "bad_language" },
    });
  });

  test("a roots file that is a directory (EISDIR) is read_failed, not a throw", () => {
    const ws = tmp();
    mkdirSync(pathOf(ws, "xx"), { recursive: true });
    expect(rootsRevision(ws, "xx")).toMatchObject({ ok: false, error: { code: "read_failed" } });
    expect(writeRoots(ws, "xx", doc(), MISSING)).toMatchObject({
      ok: false,
      error: { code: "read_failed" },
    });
  });

  test.skipIf(process.getuid?.() === 0)("an unreadable roots file (EACCES) is read_failed", () => {
    const ws = tmp();
    writeRoots(ws, "xx", doc(), MISSING);
    const file = pathOf(ws, "xx");
    chmodSync(file, 0o000);
    try {
      expect(rootsRevision(ws, "xx")).toMatchObject({ ok: false, error: { code: "read_failed" } });
      expect(writeRoots(ws, "xx", doc(), { expectedRevision: "x" })).toMatchObject({
        ok: false,
        error: { code: "read_failed" },
      });
    } finally {
      chmodSync(file, 0o600);
    }
  });
});

describe("checkAgainstProject", () => {
  const project = [sig(NOUN, "Noun")];

  test("classes the project has are 'in project', never 'usable'", () => {
    const r = checkAgainstProject(doc(), project);
    expect(r).toEqual({ inProject: 1, notInProject: [], unchecked: 0 });
  });

  test("a POS the project lacks is reported by stem and class", () => {
    const d = doc();
    const r = checkAgainstProject(d, [sig(VERB, "Verb")]);
    expect(r.inProject).toBe(0);
    expect(r.notInProject).toEqual([
      {
        id: d.entries[0]?.id,
        stem: "kitab",
        missingSignatures: [{ id: sig(NOUN).id, label: "Noun" }],
      },
    ]);
  });

  test("a feature or MPR class cannot be checked against parts of speech", () => {
    const rich = posSignature({ id: NOUN, label: "Noun" }, 1, [{ id: "mprA", label: "A" }]);
    const a = addRoot(emptyDocument("Demo", "", "en"), {
      stem: "q",
      gloss: "",
      signatures: [rich],
    });
    if (!a.ok) throw new Error(a.error.message);
    expect(checkAgainstProject(a.value.document, project)).toEqual({
      inProject: 0,
      notInProject: [],
      unchecked: 1,
    });
    expect(checkAgainstProject(a.value.document, [])).toEqual({
      inProject: 0,
      notInProject: [],
      unchecked: 1,
    });
  });
});

describe("toWire and the strict document", () => {
  const SIG_KEYS = ["canonicalEncoding", "entryCount", "features", "id", "mpr", "pos"];
  const ENTRY_KEYS = [
    "authority",
    "dateCreated",
    "dateModified",
    "gloss",
    "id",
    "signatures",
    "state",
    "stem",
  ];
  const DOC_KEYS = [
    "entries",
    "glossLanguage",
    "grammarName",
    "schemaVersion",
    "signatures",
    "sourceGrammarFingerprint",
  ];
  const keys = (o: object) => Object.keys(o).sort();

  /** A document as the host can hold it in memory: stray keys at every depth, as a spread or a UI wrapper leaves them. */
  function dirty(): LexiconDocument {
    const d = doc();
    const s = d.signatures[0] as ClassSignature;
    const e = d.entries[0] as SuppliedEntry;
    Object.assign(s, { properNoun: true, canonical_encoding: "x", entry_count: 1, label: "Noun" });
    Object.assign(s.pos as object, { extra: 1 });
    Object.assign(e, { selected: true, date_created: "x" });
    Object.assign(d, { ui: { open: true } });
    return d;
  }

  test("emits exactly the schemaVersion 2 keys, whatever the in-memory object carries", () => {
    const w = toWire(dirty());
    expect(keys(w)).toEqual(DOC_KEYS);
    expect(keys(w.signatures[0] as object)).toEqual(SIG_KEYS);
    expect(keys((w.signatures[0] as ClassSignature).pos as object)).toEqual(["id", "label"]);
    expect(keys(w.entries[0] as object)).toEqual(ENTRY_KEYS);
    // Keys, not text: a generated id or hash may contain "ui" and still be right.
    const names = new Set<string>();
    JSON.parse(JSON.stringify(w), function (this: unknown, k: string, v: unknown) {
      names.add(k);
      return v;
    });
    for (const stray of ["properNoun", "canonical_encoding", "entry_count", "selected", "ui"])
      expect(names.has(stray), stray).toBe(false);
  });

  test("is the file: the wire object equals the parsed serialized text", () => {
    const d = doc();
    expect(toWire(d)).toEqual(JSON.parse(serializeLexiconDocument(d)));
  });

  test("a stray key inside authority or state never reaches the wire", () => {
    const d = doc();
    const e = d.entries[0] as SuppliedEntry;
    e.state = { inactive: { diagnostics: ["invalidShape"], note: "x" } } as never;
    e.authority = "supplied";
    expect(JSON.stringify(toWire(d).entries[0]?.state)).toBe(
      '{"inactive":{"diagnostics":["invalidShape"]}}',
    );
    e.authority = {
      suppliedOverride: { officialEntryId: guidFromEntryId(e.id), note: null, extra: 1 },
    } as never;
    expect(JSON.stringify(toWire(d).entries[0]?.authority)).not.toContain("extra");
  });

  test.each([
    ["the document", (d: Raw) => (d.extra = 1), "extra"],
    ["a signature", (d: Raw) => (d.signatures[0].properNoun = true), "properNoun"],
    ["a signature, snake case", (d: Raw) => (d.signatures[0].entry_count = 1), "entry_count"],
    ["a ref", (d: Raw) => (d.signatures[0].pos.note = "n"), "note"],
    ["an entry", (d: Raw) => (d.entries[0].selected = true), "selected"],
    ["a state", (d: Raw) => (d.entries[0].state = { inactive: { diagnostics: [], x: 1 } }), "x"],
  ])("refuses an unknown key in %s and names it", (_where, mutate, key) => {
    const raw = JSON.parse(serializeLexiconDocument(doc()));
    mutate(raw);
    const r = validateLexiconDocument(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("invalid_document");
      expect(r.error.message).toContain(key);
    }
  });

  test("a hand-edited roots file with an extra key is a roots-file error, not a PanGloss refusal", () => {
    const raw = JSON.parse(serializeLexiconDocument(doc()));
    raw.entries[0].selected = true;
    const r = parseLexiconDocument(JSON.stringify(raw));
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_document" } });
  });
});

describe("updating, removing, and restoring added stems (#714)", () => {
  test("updateRoot updates stem, gloss, and class in place while preserving id and dateCreated", () => {
    const base = doc();
    const original = base.entries[0];
    if (!original) throw new Error("no entry");
    const verb = sig(VERB, "Verb");
    const updated = must(
      updateRoot(
        base,
        original.id,
        { stem: "  makan  ", gloss: "eat", signatures: [verb] },
        { now: "2026-12-25 12:00:00.000" },
      ),
    );
    expect(updated.entry).toEqual({
      id: original.id,
      stem: "makan",
      gloss: "eat",
      signatures: [verb.id],
      dateCreated: original.dateCreated,
      dateModified: "2026-12-25 12:00:00.000",
      authority: original.authority,
      state: "active",
    });
    expect(updated.document.entries).toHaveLength(1);
    // Unreferenced Noun signature is pruned automatically.
    expect(updated.document.signatures.map((s) => s.id)).toEqual([verb.id]);
  });

  test("updateRoot refuses a missing id or empty stem", () => {
    const base = doc();
    const missing = updateRoot(base, newEntryId(), {
      stem: "x",
      gloss: "",
      signatures: [sig(NOUN, "Noun")],
    });
    expect(missing).toMatchObject({ ok: false, error: { code: "not_found" } });
    if (!missing.ok) expect(missing.error.message).not.toContain("pgl_");
    const entry = base.entries[0];
    if (!entry) throw new Error("no entry");
    const empty = updateRoot(base, entry.id, {
      stem: "   ",
      gloss: "",
      signatures: [sig(NOUN, "Noun")],
    });
    expect(empty).toMatchObject({ ok: false, error: { code: "invalid_stem" } });
  });

  test("removeRoot and restoreRoot round-trip an entry and its signatures exactly", () => {
    const base = doc();
    const entry = base.entries[0];
    if (!entry) throw new Error("no entry");
    const removed = must(removeRoot(base, entry.id));
    expect(removed.document.entries).toEqual([]);
    expect(removed.document.signatures).toEqual([]);
    expect(removed.removed).toEqual(entry);
    const restored = must(
      restoreRoot(removed.document, removed.removed, removed.removedSignatures),
    );
    expect(restored.document).toEqual(base);
    const missing = removeRoot(removed.document, entry.id);
    expect(missing).toMatchObject({ ok: false, error: { code: "not_found" } });
    if (!missing.ok) expect(missing.error.message).not.toContain("pgl_");
  });

  test("updateRootInFile, removeRootInFile, and restoreRootInFile write only the workspace roots file", () => {
    const ws = tmp();
    const target = {
      workspaceDir: ws,
      lang: "id",
      grammarName: "Demo",
      glossLanguage: "en",
    };
    const base = doc();
    const entry = base.entries[0];
    if (!entry) throw new Error("no entry");
    must(writeRoots(ws, "id", base, MISSING));
    const verb = sig(VERB, "Verb");
    const staleRev = revOf(ws, "id");

    const updated = must(
      updateRootInFile(
        target,
        entry.id,
        { stem: "zog", gloss: "tree", signatures: [verb] },
        { expectedRevision: staleRev },
      ),
    );
    expect(updated.entry.id).toBe(entry.id);
    expect(updated.entry.stem).toBe("zog");
    expect(must(readRoots(ws, "id"))?.entries[0]?.gloss).toBe("tree");

    // A write with the stale revision is refused as revision_conflict.
    expect(
      updateRootInFile(
        target,
        entry.id,
        { stem: "clobber", gloss: "bad", signatures: [verb] },
        { expectedRevision: staleRev },
      ),
    ).toMatchObject({ ok: false, error: { code: "revision_conflict" } });

    const removed = must(removeRootInFile(target, entry.id));
    expect(must(readRoots(ws, "id"))?.entries).toEqual([]);

    must(restoreRootInFile(target, removed.removed, removed.removedSignatures));
    expect(must(readRoots(ws, "id"))?.entries[0]).toMatchObject({
      id: entry.id,
      stem: "zog",
      gloss: "tree",
      signatures: [verb.id],
    });
  });
});

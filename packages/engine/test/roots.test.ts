import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openProject, ProjectIndex } from "@vern/fieldworks";
import { describe, expect, test } from "vitest";
import type { ClassSignature, LexiconDocument, SuppliedEntry } from "../src/roots/index.ts";
import {
  addRoot,
  classPickerFromCatalog,
  classPickerFromIndex,
  emptyDocument,
  fieldWorksLocationProblem,
  guidFromEntryId,
  newEntryId,
  parseLexiconDocument,
  posSignature,
  readRoots,
  reconcile,
  rootsPath,
  rootsRevision,
  serializeLexiconDocument,
  writeRoots,
} from "../src/roots/index.ts";

const demoDir = join(import.meta.dirname, "../../fieldworks/test/fixtures/Demo");
const NOUN = "10000000-0000-0000-0000-000000000001";
const VERB = "10000000-0000-0000-0000-000000000002";

const tmp = () => mkdtempSync(join(tmpdir(), "vern-roots-"));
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
    ["wrong schema", JSON.stringify({ ...doc(), schemaVersion: 2 }), "unsupported_schema"],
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
    expect(rootsPath("/w", "swh")).toBe(join("/w", ".pangloss", "roots.swh.json"));
    expect(() => rootsPath("/w", "../x")).toThrow();
  });

  test("missing file reads as undefined; write then read round trips; no temp file left", () => {
    const ws = tmp();
    expect(readRoots(ws, "xx")).toEqual({ ok: true, value: undefined });
    const d = doc();
    expect(writeRoots(ws, "xx", d)).toEqual({ ok: true, value: rootsPath(ws, "xx") });
    expect(readRoots(ws, "xx")).toEqual({ ok: true, value: d });
    expect(readdirSync(join(ws, ".pangloss"))).toEqual(["roots.xx.json"]);
  });

  test("an invalid document is not written and an existing file is kept", () => {
    const ws = tmp();
    const d = doc();
    writeRoots(ws, "xx", d);
    const before = readFileSync(rootsPath(ws, "xx"), "utf8");
    const bad = { ...d, entries: [{ ...(d.entries[0] as SuppliedEntry), stem: "" }] };
    expect(writeRoots(ws, "xx", bad).ok).toBe(false);
    expect(readFileSync(rootsPath(ws, "xx"), "utf8")).toBe(before);
  });

  test("a corrupt file is an error value, not a throw", () => {
    const ws = tmp();
    mkdirSync(join(ws, ".pangloss"));
    writeFileSync(rootsPath(ws, "xx"), "nope");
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

  test("posSignature uses the PanGloss canonical encoding", () => {
    expect(sig("p").canonical_encoding).toBe('{"pos":"p","features":[],"mpr":[]}');
    expect(sig("p").id).toMatch(/^sig_[0-9a-f]{64}$/);
  });
});

describe("PanGloss vector", () => {
  // From pg-lexicon tests/class_catalog.rs at v0.39.21 (`canonical_encoding_and_signature_id_are_golden`).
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
    canonical_encoding: encoding,
    entry_count: 1,
  };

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
    const r = writeRoots(ws, "xx", doc());
    expect(r).toMatchObject({ ok: false, error: { code: "fieldworks_location" } });
    expect(existsSync(join(ws, ".pangloss"))).toBe(false);
  });

  test("a write after the file changed is refused and keeps the other edit", () => {
    const ws = tmp();
    writeRoots(ws, "xx", doc());
    const rev = rootsRevision(ws, "xx");
    const other = emptyDocument("Demo", "fp1", "en");
    writeRoots(ws, "xx", other); // another writer
    const r = writeRoots(ws, "xx", doc(), { expectedRevision: rev });
    expect(r).toMatchObject({ ok: false, error: { code: "revision_conflict" } });
    expect(readRoots(ws, "xx")).toEqual({ ok: true, value: other });
    expect(writeRoots(ws, "xx", doc(), { expectedRevision: rootsRevision(ws, "xx") }).ok).toBe(
      true,
    );
  });

  test("a missing file has the revision 'missing'", () => {
    const ws = tmp();
    expect(rootsRevision(ws, "xx")).toBe("missing");
    expect(writeRoots(ws, "xx", doc(), { expectedRevision: "missing" }).ok).toBe(true);
  });
});

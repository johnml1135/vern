import { cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ProjectIndex } from "@vern/fieldworks";
import { GDR_TABLE_STYLES, parse } from "@vern/fwmd";
import { describe, expect, test } from "vitest";
import { type LinkCandidate, linkCandidates, linkMarkup } from "./guide-link.ts";
import { projectOf } from "./guide-source.ts";

const fixture = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../fieldworks/test/fixtures/guide/Guide.fwdata.xml",
);

async function indexOf(file: string): Promise<ProjectIndex> {
  const dir = mkdtempSync(join(tmpdir(), "vern-gl-"));
  mkdirSync(join(dir, "WritingSystemStore"));
  const fwdata = join(dir, "P.fwdata");
  cpSync(file, fwdata);
  return ProjectIndex.build(fwdata);
}

const GUID = "7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const project = {
  analysis: "en",
  vernacular: "qaa",
  writingSystems: {
    en: { lang: "en", dir: "ltr" as const, font: "Charis SIL" },
    qaa: { lang: "qaa", dir: "ltr" as const, font: "Charis SIL" },
  },
};

describe("link picker items", () => {
  test("the Guide fixture offers its sections, linked by GUID", async () => {
    const ix = await indexOf(fixture);
    const items = linkCandidates(ix, projectOf(ix));
    const guide = items.filter((i) => i.kind === "guide");
    expect(guide.map((i) => i.description)).toEqual(["Guide GDR-1", "Guide GDR-2"]);
    const section = guide.find((i) => i.description.includes("GDR-2"));
    expect(section?.name).toBe("Nasal assimilation");
    if (!section) throw new Error("no section");
    expect(linkMarkup(section, projectOf(ix))).toBe(
      `[Nasal assimilation](/objects/${section.guid}){.name}`,
    );
  });
});

describe("link text", () => {
  test("a lexicon entry is a root-path link with its GUID and homograph number", () => {
    const c: LinkCandidate = {
      kind: "lexicon",
      guid: GUID,
      name: "palit",
      ws: "qaa",
      path: "/lexicon/palit(2)",
      description: "",
    };
    expect(linkMarkup(c, project)).toBe(`[palit](/lexicon/palit(2)){.v .name guid=${GUID}}`);
  });

  test("an item with no path is written as an object alias", () => {
    const c: LinkCandidate = { kind: "guide", guid: GUID, name: "Noun", ws: "en", description: "" };
    expect(linkMarkup(c, project)).toBe(`[Noun](/objects/${GUID}){.name}`);
  });

  test("a name with a space puts the destination in angle brackets, and the result parses clean", () => {
    const c: LinkCandidate = {
      kind: "lexicon",
      guid: GUID,
      name: "Noun (common)",
      ws: "en",
      path: "/lexicon/Noun (common)",
      description: "",
    };
    const md = linkMarkup(c, project);
    expect(md).toBe(`[Noun (common)](</lexicon/Noun (common)>){.name guid=${GUID}}`);
    const doc = parse(md, {
      project: { ...project, objects: [{ guid: GUID, name: c.name, path: c.path }] },
      tableStyles: GDR_TABLE_STYLES,
      mode: "inline",
    });
    expect(doc.findings.filter((f) => f.severity === "error")).toEqual([]);
  });
});

// Only the four methods linkCandidates calls.
function fakeIndex(
  texts: string[],
  entries: number,
  headword: (i: number) => string = (i) => `word${i}`,
): ProjectIndex {
  return {
    guide: () => undefined,
    texts: () =>
      texts.map((t, i) => ({
        id: `0000000${i}-0000-4000-8000-000000000000`,
        title: { en: t },
        paragraphs: [],
      })),
    entryIds: () => Array.from({ length: entries }, (_, i) => `e${i}`),
    entry: (id: string) => ({
      id,
      headword: { qaa: headword(Number(id.slice(1))) },
      lexemeForm: {},
      morphType: {},
      allomorphs: [],
      senses: [],
      entryRefs: [],
    }),
  } as unknown as ProjectIndex;
}

describe("link picker search", () => {
  test("two texts with one title get GUID digits in their paths", () => {
    const items = linkCandidates(fakeIndex(["Kuwento", "Kuwento", "Other"], 0), project);
    expect(items.map((i) => i.path)).toEqual([
      "/texts/Kuwento(00000000)",
      "/texts/Kuwento(00000001)",
      "/texts/Other",
    ]);
  });

  test("a large lexicon is capped and searched, not listed", () => {
    const ix = fakeIndex([], 50_000);
    expect(linkCandidates(ix, project)).toHaveLength(200);
    const hit = linkCandidates(ix, project, "word49999");
    expect(hit.map((i) => i.name)).toEqual(["word49999"]);
    expect(linkCandidates(ix, project, "word4999", 5)).toHaveLength(5);
  });
});

describe("link picker normalisation (#248)", () => {
  // FieldWorks stores NFD; a person types NFC, or the other way round. Tamil O is U+0BCA (NFC) / U+0BC6 U+0BBE (NFD).
  const NFC = "\u0BAA\u0BCA\u0BA9\u0BCD";
  const NFD = NFC.normalize("NFD");

  test("a headword stored NFD is found by its NFC and NFD spellings, and shown as stored", () => {
    expect(NFC).not.toBe(NFD);
    const ix = fakeIndex([], 1, () => NFD);
    for (const q of [NFC, NFD]) {
      const hit = linkCandidates(ix, project, q);
      expect(hit.map((i) => i.name)).toEqual([NFD]);
    }
  });

  test("a headword stored NFC is found by its NFD spelling", () => {
    const ix = fakeIndex([], 1, () => NFC);
    expect(linkCandidates(ix, project, NFD).map((i) => i.name)).toEqual([NFC]);
  });

  test("case is still folded", () => {
    const ix = fakeIndex([], 1, () => "Palit");
    expect(linkCandidates(ix, project, "pALIT").map((i) => i.name)).toEqual(["Palit"]);
  });
});

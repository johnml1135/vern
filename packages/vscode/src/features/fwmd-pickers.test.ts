import { cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { WordAnalysis } from "@vern/engine";
import { ProjectIndex } from "@vern/fieldworks";
import { parse, serialize } from "@vern/fwmd";
import { indonesianWs, membaca } from "@vern/ui/sample";
import { describe, expect, test } from "vitest";
import {
  formTablesKept,
  linkItems,
  linkMarkupOf,
  morphemeSenses,
  wireAnalyses,
} from "./fwmd-pickers.ts";
import { projectOf } from "./guide-source.ts";

const fixture = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../fieldworks/test/fixtures/guide/Guide.fwdata.xml",
);

describe("live editor picker requests", () => {
  test("link items come from the index and the markup round-trips through the writer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-pk-"));
    mkdirSync(join(dir, "WritingSystemStore"));
    cpSync(fixture, join(dir, "P.fwdata"));
    const ix = await ProjectIndex.build(join(dir, "P.fwdata"));
    const project = projectOf(ix);
    const items = linkItems(ix, project, "");
    expect(items.length).toBeGreaterThan(1);
    const first = items[0];
    if (!first) throw new Error("no items");
    const markup = linkMarkupOf(ix, project, first.guid);
    expect(markup).toContain(`(/objects/${first.guid})`);
    expect(linkMarkupOf(ix, project, "no-such-guid")).toBeUndefined();
    const text = `---\nfwmd: 1\n---\n\nSee ${markup}.\n`;
    expect(serialize(parse(text, {}), { project })).toBe(text);
  });

  test("an analysis is listed as interlinear rows with the tier words it would write", () => {
    const [first] = wireAnalyses(membaca, indonesianWs, undefined);
    expect(first?.tab).toBe("A1");
    expect(first?.rows.map((r) => r.label)).toEqual([
      "Morphemes",
      "Lex. Entries",
      "Lex. Gloss",
      "Lex. Gram. Info.",
    ]);
    expect(first?.tiers.ge).toBe("AV-read");
  });

  test("every analysis of a word is listed, not the first eight (#375)", () => {
    const one = membaca.analyses[0];
    if (!one) throw new Error("no analysis");
    const many: WordAnalysis = {
      ...membaca,
      analyses: Array.from({ length: 12 }, (_, i) => ({ ...one, id: `analysis-${i}`, index: i })),
    };
    const out = wireAnalyses(many, indonesianWs, undefined);
    expect(out).toHaveLength(12);
    expect(out.at(-1)?.tab).toBe("A12");
  });

  test("the selected words are the link's text and the markup still round-trips (#373)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-pk-"));
    mkdirSync(join(dir, "WritingSystemStore"));
    cpSync(fixture, join(dir, "P.fwdata"));
    const ix = await ProjectIndex.build(join(dir, "P.fwdata"));
    const project = projectOf(ix);
    const first = linkItems(ix, project, "")[0];
    if (!first) throw new Error("no items");
    const markup = linkMarkupOf(ix, project, first.guid, "the old road] north");
    expect(markup).toContain(`(/objects/${first.guid})`);
    expect(markup).toContain("the old road");
    const text = `---\nfwmd: 1\n---\n\nSee ${markup}.\n`;
    expect(serialize(parse(text, {}), { project })).toBe(text);
  });
});

describe("the senses of the entries that have a morpheme's form (#372)", () => {
  const demo = join(
    dirname(fileURLToPath(import.meta.url)),
    "../../../fieldworks/test/fixtures/Demo/Demo.fwdata.xml",
  );
  const project = {
    analysis: "en",
    vernacular: "xx",
    writingSystems: {
      en: { lang: "en", dir: "ltr" as const, font: "Charis SIL" },
      xx: { lang: "xx", dir: "ltr" as const, font: "Charis SIL" },
    },
  };
  async function index() {
    const dir = mkdtempSync(join(tmpdir(), "vern-ms-"));
    mkdirSync(join(dir, "WritingSystemStore"));
    cpSync(demo, join(dir, "P.fwdata"));
    return ProjectIndex.build(join(dir, "P.fwdata"));
  }
  test("a form lists the senses of every entry spelled so, as one gloss morpheme each", async () => {
    const ix = await index();
    const senses = morphemeSenses(ix, project, "ba");
    expect(senses.length).toBeGreaterThanOrEqual(2);
    expect(new Set(senses.map((s) => s.entry)).size).toBeGreaterThanOrEqual(2);
    for (const s of senses) expect(s.gloss).toMatch(/^[^\s\-=]+$/);
    expect(new Set(senses.map((s) => s.key)).size).toBe(senses.length);
  });
  test("the form tables are capped: an old index's table is dropped, and its answers are rebuilt", async () => {
    const first = await index();
    const before = morphemeSenses(first, project, "ba");
    for (let i = 0; i < 6; i++) morphemeSenses(await index(), project, "ba");
    expect(formTablesKept()).toBeLessThanOrEqual(3);
    expect(morphemeSenses(first, project, "ba")).toEqual(before);
  });
  test("the markers of an affix and the case of the form do not matter; an unknown form lists nothing", async () => {
    const ix = await index();
    expect(morphemeSenses(ix, project, "-me-").length).toBeGreaterThan(0);
    expect(morphemeSenses(ix, project, "ME").map((s) => s.key)).toEqual(
      morphemeSenses(ix, project, "me").map((s) => s.key),
    );
    expect(morphemeSenses(ix, project, "zzzz")).toEqual([]);
  });
});

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isSearchable, READABLE_DOCUMENT_SELECTOR, SEARCHABLE_EXTENSIONS } from "@vern/extract";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8")) as {
  contributes: {
    configuration: { properties: Record<string, { default?: unknown }> };
  };
};
const shipped = pkg.contributes.configuration.properties["vern.analysis.documentSelector"]
  ?.default as { language?: string; pattern?: string }[];

// Spell check, hover and the analysis panel work on `vern.analysis.documentSelector`; Words and Search read what the
// extract package's one table of formats lists. The manifest is static JSON, so these keep the two lists one (#224).
describe("the default document selector is the list of files Vern reads (#224)", () => {
  it("is the manifest's default, entry for entry", () => {
    expect(shipped).toEqual(READABLE_DOCUMENT_SELECTOR);
  });

  it("has a pattern for every extension Words and Search read, and none besides", () => {
    const patterns = shipped.flatMap((f) => (f.pattern ? [f.pattern] : []));
    const bare = patterns.map((p) => p.slice(p.lastIndexOf(".") + 1));
    expect(new Set(bare)).toEqual(new Set(SEARCHABLE_EXTENSIONS));
    for (const p of patterns) expect(isSearchable(p.replace("**/*", "x"))).toBe(true);
  });

  it("has a language id that selects a reader for each of its entries", () => {
    const ids = shipped.flatMap((f) => (f.language ? [f.language] : []));
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(isSearchable("untitled", id), id).toBe(true);
  });

  it("covers the kinds the issue names: plain text, Markdown, USFM, XML", () => {
    for (const name of ["a.txt", "a.md", "a.fw.md", "a.usfm", "a.sfm", "a.xml", "a.json"])
      expect(isSearchable(name), name).toBe(true);
    const patterns = shipped.map((f) => f.pattern);
    for (const e of ["txt", "md", "usfm", "sfm", "xml", "json"])
      expect(patterns, e).toContain(`**/*.${e}`);
  });
});

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isSearchable, PROSE_DOCUMENT_SELECTOR, SEARCHABLE_EXTENSIONS } from "@vern/extract";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8")) as {
  contributes: {
    configuration: { properties: Record<string, { default?: unknown }> };
  };
};
const shipped = pkg.contributes.configuration.properties["vern.analysis.documentSelector"]
  ?.default as { language?: string; pattern?: string }[];
const patterns = shipped.flatMap((f) => (f.pattern ? [f.pattern] : []));
const ids = shipped.flatMap((f) => (f.language ? [f.language] : []));

// Spell check, hover and the analysis panel work on `vern.analysis.documentSelector`. Its default is the prose and
// scripture formats of the extract package's one table (a Writer's files); Words and Search read more, data and code
// among them. The manifest is static JSON, so these keep it equal to the table (#224).
describe("the default document selector is the prose Vern reads (#224)", () => {
  it("is the manifest's default, entry for entry", () => {
    expect(shipped).toEqual(PROSE_DOCUMENT_SELECTOR);
  });

  it("has only formats Words and Search read, so the lists cannot drift apart", () => {
    const bare = new Set(patterns.map((p) => p.slice(p.lastIndexOf(".") + 1)));
    for (const e of bare) expect(SEARCHABLE_EXTENSIONS, e).toContain(e);
    for (const p of patterns) expect(isSearchable(p.replace("**/*", "x"))).toBe(true);
    for (const id of ids) expect(isSearchable("untitled", id), id).toBe(true);
  });

  it("takes plain text, Markdown, .fw.md, .fwmd and USFM files", () => {
    for (const e of ["txt", "md", "fw.md", "fwmd", "usfm", "sfm"])
      expect(patterns, e).toContain(`**/*.${e}`);
    for (const id of ["plaintext", "markdown"]) expect(ids, id).toContain(id);
  });

  it("leaves data and code files out: an English .ts or .json file gets no squiggles", () => {
    for (const e of ["json", "ts", "js", "py", "cs", "rs", "xml", "xlf", "xliff", "tmx", "resx"])
      expect(patterns, e).not.toContain(`**/*.${e}`);
    for (const id of ["json", "typescript", "javascript", "python", "csharp", "rust", "xml"])
      expect(ids, id).not.toContain(id);
    // Words and Search still read them.
    expect(isSearchable("app.ts")).toBe(true);
    expect(isSearchable("data.json")).toBe(true);
  });
});

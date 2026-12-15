import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isSearchable, READABLE_DOCUMENT_SELECTOR, SEARCHABLE_EXTENSIONS } from "@vern/extract";
import { GUIDE_EXTENSION, isGuideFile } from "@vern/fwmd";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8")) as {
  contributes: {
    languages: { id: string; filenamePatterns?: string[] }[];
    menus: Record<string, { command: string; when?: string }[]>;
    configuration: { properties: Record<string, { default?: unknown }> };
  };
};
const c = pkg.contributes;

// The manifest is static JSON, so it cannot call `isGuideFile`; this keeps its spellings the predicate's (#243).
describe("what a Guide file is (#243)", () => {
  it("is `.fw.md`, of either case and separator, and no other spelling", () => {
    expect(GUIDE_EXTENSION).toBe(".fw.md");
    for (const p of ["a.fw.md", "guide/tam.FW.MD", "C:\\g\\tam.fw.md"])
      expect(isGuideFile(p), p).toBe(true);
    for (const p of ["a.md", "tam.fwmd", "a.fw.md.json", "fw.md", "a.fw.markdown"])
      expect(isGuideFile(p), p).toBe(false);
  });

  it("is the one language contribution's file pattern", () => {
    const fwmd = c.languages.filter((l) => l.id === "fwmd");
    expect(fwmd).toHaveLength(1);
    expect(fwmd[0]?.filenamePatterns).toEqual([`*${GUIDE_EXTENSION}`]);
  });

  it("is what the preview button asks the language for, not a second spelling of the name", () => {
    const button = c.menus["editor/title"]?.find((m) => m.command === "vern.guide.openPreview");
    expect(button?.when).toBe("editorLangId == fwmd");
  });

  it("is in the default document selector, and the search reads it", () => {
    const selector = c.configuration.properties["vern.analysis.documentSelector"]?.default as {
      pattern?: string;
    }[];
    expect(selector.map((f) => f.pattern)).toContain(`**/*${GUIDE_EXTENSION}`);
    expect(isSearchable("guide/tam.fw.md")).toBe(true);
    expect(isSearchable("tam.fwmd")).toBe(false);
  });

  it("is not spelled out in any package's code but its definition", () => {
    const root = join(here, "..", "..");
    // A literal `.fw.md` (or the regex `\.fw\.md`) in code, comments stripped: tests and fixtures may spell it.
    const spelled = /\.fw\.md|\.fw\\\.md|fw\\\.md/;
    const code = (text: string) =>
      text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
    const sources = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory()
          ? e.name === "node_modules" || e.name.startsWith(".") || e.name === "dist"
            ? []
            : sources(join(dir, e.name))
          : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)
            ? [join(dir, e.name)]
            : [],
      );
    const defined = join(root, "fwmd", "src", "guide-file.ts");
    const files = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .flatMap((d) => sources(join(root, d.name, "src")));
    expect(files.length).toBeGreaterThan(100);
    for (const f of files)
      if (f !== defined) expect(code(readFileSync(f, "utf8")), f).not.toMatch(spelled);
  });
});

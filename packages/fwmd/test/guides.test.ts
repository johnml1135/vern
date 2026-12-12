import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  alignInterlinear,
  canonicalize,
  isGuideExport,
  type Project,
  parse,
  serialize,
  validate,
} from "../src/index.ts";

const dir = join(dirname(fileURLToPath(import.meta.url)), "guides");
const tableStyles = { header: "GDR Table Header", row: "GDR Table Row" };
// What the host knows about the sample project: one text segment the Guide links to.
const project: Project = {
  analysis: "en",
  vernacular: "qaa",
  writingSystems: {
    en: { lang: "en", dir: "ltr", font: "Charis SIL" },
    qaa: { lang: "qaa", dir: "ltr", font: "Doulos SIL" },
    ar: { lang: "ar", dir: "rtl", font: "Scheherazade New" },
  },
  tableStyles,
  objects: [
    {
      guid: "5b6c0e2a-1d3f-4c8e-9a71-0f2b3c4d5e6f",
      path: "/texts/Kuwento/3.2",
      tool: "interlinearEdit",
      name: "3.2",
      example: true,
    },
  ],
};
const options = { tableStyles, project };
// A whole-Guide export is not a document: `guide-export.test.ts` reads `export-small.fw.md`.
const files = readdirSync(dir).filter(
  (f) => f.endsWith(".fw.md") && !isGuideExport(readFileSync(join(dir, f), "utf8")),
);

describe("Guide samples", () => {
  it("has samples", () => expect(files.length).toBeGreaterThanOrEqual(3));
  for (const f of files) {
    const text = readFileSync(join(dir, f), "utf8");
    it(`${f} reads with no error`, () => {
      expect(validate(text, options).filter((x) => x.severity === "error")).toEqual([]);
    });
    it(`${f} is canonical: writing what was read gives it back`, () => {
      expect(serialize(parse(text, options), options)).toBe(text);
    });
    it(`${f} round-trips through the model and canonicalize is idempotent`, () => {
      const once = canonicalize(text, options);
      expect(canonicalize(once, options)).toBe(once);
    });
  }

  it("keeps the Guide blocks in order", () => {
    const doc = parse(readFileSync(join(dir, "phonology.fw.md"), "utf8"), options);
    const kinds = doc.blocks.map((b) => b.kind);
    expect(kinds).toContain("interlinear");
    expect(kinds.filter((k) => k === "fence")).toHaveLength(3);
    expect(kinds).toContain("table");
    const il = doc.blocks.find((b) => b.kind === "interlinear");
    if (il?.kind !== "interlinear") throw new Error("no interlinear");
    expect(il.lines.map((l) => l.label)).toEqual(["word", "morphemes", "gloss", "translation"]);
    const aligned = alignInterlinear(il.lines);
    expect(aligned.misaligned).toBe(false);
    expect(aligned.columns.map((c) => c.word)).toEqual(["mpala", "tonu"]);
    expect(aligned.translation).toBe("two hands");
  });
});

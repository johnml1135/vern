/**
 * FieldWorks Markdown's parser as vern vendors it (`vendor/markdown-it-fwmd/`, #563): it is the pinned commit, it passes
 * FWMD's own expected results, and vern's block reading of them equals the whole-file reading, also after an edit.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { blockFormatOf, fwmdExtractor, markdownExtractor } from "../src/index.ts";
import { canCutBefore, readBlock, readContext } from "../vendor/markdown-it-fwmd/runs.js";
import { exact, firstDifference, readByBlocks, scanString } from "./block-helpers.ts";

const root = join(import.meta.dirname, "..", "..", "..");
const vendor = join(root, "packages/extract/vendor/markdown-it-fwmd");
const json = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;

interface CutCase {
  name: string;
  lines: string[];
  line: number;
  answer: string;
  held?: number;
}
const fixtures = json<Record<string, { input: string; runs: unknown }>>(
  join(vendor, "expected-runs.json"),
);
const { cases } = json<{ cases: CutCase[] }>(join(vendor, "cut-points.json"));

describe("the vendored parser", () => {
  it("is the commit fwmd.pin.json names, file for file (node scripts/vendor-fwmd-runs.mjs)", () => {
    const pin = json<{ commit: string }>(join(root, "fwmd.pin.json"));
    const provenance = json<{ commit: string; sha256: Record<string, string> }>(
      join(vendor, "PROVENANCE.json"),
    );
    expect(provenance.commit).toBe(pin.commit);
    expect(readdirSync(vendor, { recursive: true }).sort()).toEqual(
      [...Object.keys(provenance.sha256), "PROVENANCE.json"].sort(),
    );
    for (const [name, hash] of Object.entries(provenance.sha256)) {
      const found = createHash("sha256").update(readFileSync(join(vendor, name)));
      expect(found.digest("hex"), name).toBe(hash);
    }
  });

  it("gives FWMD's expected runs for each of its fixtures", () => {
    expect(Object.keys(fixtures).length).toBeGreaterThan(100);
    for (const [name, { input, runs }] of Object.entries(fixtures)) {
      const context = readContext(input, { fwmd: true });
      expect(readBlock(input, { context, offset: 0 }).runs, name).toEqual(runs);
    }
  });

  it("answers FWMD's cut points", () => {
    expect(cases.length).toBeGreaterThan(20);
    for (const c of cases) {
      const lineAt = (n: number) =>
        c.held !== undefined && n < c.held ? undefined : c.lines[n - 1];
      expect(canCutBefore(c.line, lineAt), c.name).toBe(c.answer);
    }
  });
});

describe("reading in pieces equals reading the whole", () => {
  const formats = [fwmdExtractor, markdownExtractor];
  const same = (text: string, label: string): void => {
    for (const ex of formats) {
      const d = firstDifference(
        exact(ex.extract(text)),
        exact(readByBlocks(text, blockFormatOf(ex))),
      );
      expect(d, `${label} as ${ex.id}`).toBe("");
    }
  };

  it("never starts a block where FWMD says a piece may not start", () => {
    for (const c of cases.filter(
      (x) => x.answer !== "yes" && x.held === undefined && x.line <= x.lines.length,
    )) {
      const text = c.lines.join("\n");
      const at = c.lines.slice(0, c.line - 1).reduce((n, l) => n + l.length + 1, 0);
      for (const ex of formats) {
        const starts = scanString(text, blockFormatOf(ex)).outline.blocks.map((b) => b.start);
        // The first line, and the line after the front matter, are where vern may always start.
        if (at > 0) expect(starts, `${c.name} as ${ex.id}`).not.toContain(at);
      }
    }
  });

  it("when an HTML comment or a code fence runs past the end of the `:::` div it starts in", () => {
    const tail = Array.from({ length: 3000 }, (_, i) => `word${i} more\n\n`).join("");
    for (const [open, close] of [
      ["<!--", "-->"],
      ["```", "```"],
    ])
      same(`::: {lang=ar}\n\n${open}\n\n:::\n\n${tail}${close}\n\nend\n`, `${open} over a div end`);
  });

  it("for each of FWMD's fixtures", () => {
    for (const [name, { input }] of Object.entries(fixtures)) same(input, name);
  });

  it("for all of them as one long file, and again after an edit in the middle", () => {
    const front = /^---\r?\n[\s\S]*?\r?\n---\r?\n/;
    const body = Object.values(fixtures)
      .map((f) => f.input.replace(front, ""))
      .join("\n\n");
    const text = `---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n${body.repeat(2)}`;
    same(text, "joined");
    const at = text.indexOf("\n\n", Math.floor(text.length / 2)) + 2;
    for (const typed of ["typed words\n\n", "::: {lang=ar}\n\n", "```\n", "<!--\n", "- item\n\n"])
      same(text.slice(0, at) + typed + text.slice(at), `after typing ${JSON.stringify(typed)}`);
  });
});

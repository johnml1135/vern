import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cells, cursorLines, type Item, rendered, scanLive } from "./fwmd-live.ts";

const slice = (text: string, i: Item) => text.split("\n")[i.line]?.slice(i.start, i.end);

describe("scanLive (spike #237, prototype A)", () => {
  it("hides the brackets and attributes of a vernacular span and styles its text", () => {
    const text = "see [kitabu]{.v} now";
    const m = scanLive(text);
    expect(m.hide.map((i) => slice(text, i))).toEqual(["[", "]{.v}"]);
    expect(m.vernacular.map((i) => slice(text, i))).toEqual(["kitabu"]);
  });

  it("reads bold and italic attributes and **bold**", () => {
    const text = "[Corpus.]{bold=on} and [x]{italic=on} and **y**";
    const m = scanLive(text);
    expect(m.bold.map((i) => slice(text, i))).toEqual(["Corpus.", "y"]);
    expect(m.italic.map((i) => slice(text, i))).toEqual(["x"]);
  });

  it("leaves a span with attributes it does not know raw", () => {
    const m = scanLive("[x]{tool=lexiconEdit}");
    expect(m.hide).toEqual([]);
  });

  it("dims front matter as one unit and starts the body after it", () => {
    const m = scanLive("---\nfwmd: 1\n---\n# Title\n");
    expect(m.dim.map((i) => i.line)).toEqual([0, 1, 2]);
    expect(m.dim.every((i) => i.first === 0 && i.last === 2)).toBe(true);
    expect(m.heading[0].map((i) => i.line)).toEqual([3]);
  });

  it("dims the front matter of each section of a whole-Guide export", () => {
    const m = scanLive("---\nfwmd: 1\n---\ntext\n---\nfwmd: 1\n---\n");
    expect(m.dim.map((i) => i.line)).toEqual([0, 1, 2, 4, 5, 6]);
    expect(m.dim.map((i) => i.first)).toEqual([0, 0, 0, 4, 4, 4]);
  });

  it("hides a heading marker and sizes the text", () => {
    const text = "### How it works";
    const m = scanLive(text);
    expect(m.hide.map((i) => slice(text, i))).toEqual(["### "]);
    expect(m.heading[2].map((i) => slice(text, i))).toEqual(["How it works"]);
  });

  it("draws a field fence as a label and its closing fence quietly", () => {
    const m = scanLive("::: {field=title}\nName\n:::\n");
    expect(m.before.map((i) => i.text)).toEqual(["TITLE"]);
    expect(m.dim.map((i) => i.line)).toEqual([2]);
  });

  it("summarises a motif-query fence and dims its body", () => {
    const m = scanLive("```motif-query\nid: a\ntitle: Words\nrun: x\n```\n");
    expect(m.before[0]?.text).toBe("motif-query: Words");
    expect(m.after[0]?.text).toContain("3 lines");
    expect(m.dim.map((i) => i.line)).toEqual([1, 2, 3, 4]);
  });

  it("aligns interlinear columns by grapheme width", () => {
    const text = [
      "::: {.interlinear}",
      "word: [செல்வதற்காக]{.v}",
      "morphemes: [செல்-வ]{.v}",
      "gloss: go-FUT",
      "translation: in order to go",
      ":::",
    ].join("\n");
    const m = scanLive(text);
    expect(m.before.map((i) => i.text)).toEqual(["word", "morph", "gloss", "free"]);
    expect(m.pad.length).toBe(2);
    // Each padded token gets exactly the difference to the widest in its column.
    const [w0 = 0, w1 = 0, w2 = 0] = ["செல்வதற்காக", "செல்-வ", "go-FUT"].map(cells);
    expect(m.pad.map((p) => p.width)).toEqual([w0 - w1, w0 - w2]);
  });

  it("shows an item raw when any cursor line is inside its unit", () => {
    const fm = scanLive("---\nfwmd: 1\n---\n").dim[0] as Item;
    expect(rendered(fm, cursorLines([{ start: 1, end: 1 }]))).toBe(false);
    expect(rendered(fm, cursorLines([{ start: 3, end: 3 }]))).toBe(true);
    // A selection covers every line it spans.
    expect(cursorLines([{ start: 2, end: 4 }])).toEqual(new Set([2, 3, 4]));
  });

  it("reads the real guides without throwing", () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "fwmd", "test", "guides");
    for (const f of ["frame", "mixed-scripts", "phonology"]) {
      const m = scanLive(readFileSync(join(dir, `${f}.fw.md`), "utf8"));
      expect(m.hide.length).toBeGreaterThan(0);
    }
  });
});

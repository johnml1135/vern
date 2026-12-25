import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without types
import {
  generateWorkspace,
  lemmasOf,
  MISSPELLING,
  ROOT_FORMS,
  SUFFIX_FORMS,
  startsWithSign,
  UNKNOWN_FORMS,
  WRONG_SCRIPT_FIX,
  WRONG_SCRIPT_WORD,
} from "./integration-fixture.mjs";

// The integration suite's fixture must be the same on every machine and put the planted forms where the
// manifest says (#218); a smaller size here keeps the test fast, the logic is the one CI runs at full size.
const lemmas = Array.from(
  { length: 300 },
  (_, i) => `ல${"ா".repeat(i % 3)}${String.fromCodePoint(0x0b85 + (i % 12))}${i}`,
);
const sizes = { files: 120, filesPerFolder: 20, wordListLines: 600, distinctInList: 400 };

describe("integration fixture", () => {
  const make = (seed: number) => {
    const dir = mkdtempSync(join(tmpdir(), "vern-fixture-"));
    const manifest = generateWorkspace(dir, lemmas, seed, sizes);
    return { dir, manifest };
  };

  it("is deterministic for a seed and differs for another", () => {
    const a = make(1);
    const b = make(1);
    const c = make(2);
    try {
      expect(readFileSync(join(a.dir, a.manifest.wordList.file), "utf8")).toBe(
        readFileSync(join(b.dir, b.manifest.wordList.file), "utf8"),
      );
      expect(a.manifest.planted).toEqual(b.manifest.planted);
      expect(readFileSync(join(c.dir, c.manifest.wordList.file), "utf8")).not.toBe(
        readFileSync(join(a.dir, a.manifest.wordList.file), "utf8"),
      );
    } finally {
      for (const x of [a, b, c]) rmSync(x.dir, { recursive: true, force: true });
    }
  });

  it("plants every form at the place the manifest names and ends the word list with the misspelling", () => {
    const { dir, manifest } = make(3);
    try {
      expect(manifest.planted.map((p: { word: string }) => p.word).sort()).toEqual(
        [...ROOT_FORMS, ...SUFFIX_FORMS].sort(),
      );
      for (const p of manifest.planted as {
        word: string;
        file: string;
        line: number;
        column: number;
      }[]) {
        const line = readFileSync(join(dir, p.file), "utf8").split("\n")[p.line] ?? "";
        expect(line.slice(p.column).startsWith(p.word)).toBe(true);
      }
      const list = readFileSync(join(dir, manifest.wordList.file), "utf8").split("\n");
      expect(list.length).toBe(sizes.wordListLines + 1);
      expect(list[sizes.wordListLines - 1]).toBe(MISSPELLING);
      expect(list.filter((w) => w === MISSPELLING)).toHaveLength(1);
      const story = readFileSync(join(dir, manifest.story.file), "utf8").split("\n");
      expect(
        story[manifest.story.misspellingLine]?.slice(manifest.story.misspellingColumn),
      ).toMatch(new RegExp(`^${MISSPELLING}`));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a vocabulary that is not the sample's", () => {
    expect(() =>
      generateWorkspace(mkdtempSync(join(tmpdir(), "vern-fixture-")), ["a"], 1, sizes),
    ).toThrow(/lemmas/);
  });

  it("plants each unknown word where the manifest says, with the tokens it counts (#280)", () => {
    const { dir, manifest } = make(4);
    try {
      expect(manifest.unknown.map((u: { word: string }) => u.word)).toEqual(UNKNOWN_FORMS);
      for (const u of manifest.unknown as {
        word: string;
        tokens: number;
        files: { file: string; count: number }[];
      }[]) {
        let total = 0;
        for (const f of u.files) {
          const n = readFileSync(join(dir, f.file), "utf8")
            .split(/\s+/)
            .filter((w) => w === u.word).length;
          expect(n).toBe(f.count);
          total += n;
        }
        expect(total).toBe(u.tokens);
        expect(new Set(u.files.map((f) => f.file)).size).toBe(u.files.length);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("plants the wrong-script word with a real PanGloss fix in two corpus files (#560)", () => {
    const { dir, manifest } = make(5);
    try {
      expect(manifest.wrongScript.word).toBe(WRONG_SCRIPT_WORD);
      expect(manifest.wrongScript.fix).toBe(WRONG_SCRIPT_FIX);
      expect(manifest.wrongScript.files).toHaveLength(2);
      for (const f of manifest.wrongScript.files as { file: string; count: number }[]) {
        const n = readFileSync(join(dir, f.file), "utf8")
          .split(/\s+/)
          .filter((w) => w === WRONG_SCRIPT_WORD).length;
        expect(n).toBe(f.count);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// A suffix stored without its hyphen starts with a dependent sign; a picture draws it as a dotted circle, and a
// font set without U+25CC shows a box (#362). Such a form is not a word of the generated text.
describe("lemmasOf", () => {
  it("leaves out forms that start with a Tamil vowel sign or virama", () => {
    const xml = ["ாள்", "ிரு", "்", "செல்", "வா"].map((w) => `<AUni ws="ta">${w}</AUni>`).join("");
    expect(lemmasOf(xml)).toEqual(["செல்", "வா"]);
    expect(startsWithSign("ுடன்")).toBe(true);
    expect(startsWithSign("செல்")).toBe(false);
  });
});

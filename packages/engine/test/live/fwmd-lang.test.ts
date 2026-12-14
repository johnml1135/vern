import { copyFileSync, cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectIndex } from "@vern/fieldworks";
import { describe, expect, it } from "vitest";
import {
  findWordforms,
  languageSourcesFor,
  ServeEngine,
  vernacularFilter,
} from "../../src/index.ts";
import { segmenter } from "../segmenter.ts";

// Integration (#316): a real-sized .fw.md on the public tam sample grammar with the pinned PanGloss. Tamil is marked
// with lang=ta spans, `.v` and a div; English is unmarked or in a lang=en span; an Arabic div is in the way. Spell
// reads the words of the Tamil spans and no others; search finds words only in vernacular spans.
const bin = process.env.PANGLOSS_BIN;
const tam = process.env.VERN_TEST_TAM;

describe.skipIf(!bin || !tam)("FWMD language on the tam sample grammar (#316)", () => {
  it("checks and finds only the Tamil spans of a thousand-line Guide", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-fwmd-lang-"));
    const copy = join(dir, "tam.fwdata");
    copyFileSync(tam as string, copy);
    try {
      cpSync(join(tam as string, "..", "WritingSystemStore"), join(dir, "WritingSystemStore"), {
        recursive: true,
      });
    } catch {
      // optional
    }
    const index = await ProjectIndex.build(copy, {});
    const stems = [
      ...new Set(
        index.entryIds().flatMap((id) => {
          const e = index.entry(id);
          return Object.values(e?.lexemeForm ?? {}).filter((f) => /^[஀-௿]+$/.test(f));
        }),
      ),
    ];
    const endings = ["கிறான்", "ான்", "வான்"];
    const tamil = stems.flatMap((s) => endings.map((e) => s + e)).slice(0, 3000);
    expect(tamil.length).toBeGreaterThan(300);
    const lines: string[] = [
      "---\nfwmd: 1\nvernacular: ta\nanalysis: en\nwriting-systems:\n  ta:\n    font: Noto Sans Tamil\n  en:\n    font: Charis SIL\n---\n",
    ];
    const marked = new Set<string>();
    for (let i = 0; i < tamil.length; i += 3) {
      const [a, b, c] = [tamil[i], tamil[i + 1], tamil[i + 2]] as string[];
      marked.add(a);
      if (b) marked.add(b);
      lines.push(
        `Unmarked english note ${i} says [${a}]{lang=ta} and ${b ? `[${b}]{.v}` : ""} but [shelf${i}]{lang=en} ${c ?? ""}\n`,
      );
      if (i % 300 === 0) lines.push("::: {lang=ar dir=rtl}\n\nمرحبا بالعالم\n\n:::\n");
    }
    const text = lines.join("\n");
    const file = { path: "docs/big.fw.md", text };
    const settings = { projectDefault: "ta" };
    const found = await findWordforms([file], {
      segmenter,
      vernacular: vernacularFilter(["ta"], (f) => languageSourcesFor(settings, f)),
    });
    const words = [...found.wordforms.keys()];
    expect(words.length).toBeGreaterThan(300);
    for (const w of words) expect(/[஀-௿]/.test(w), w).toBe(true);
    expect(words.some((w) => /shelf|english|مرحبا/.test(w))).toBe(false);

    const engine = new ServeEngine({ command: bin as string, readyTimeoutMs: 120_000 });
    try {
      const loaded = await engine.loadProject(copy);
      if (!loaded.ok) throw new Error(loaded.error.message);
      const verdicts = await engine.check(words.slice(0, 500));
      if (!verdicts.ok) throw new Error(verdicts.error.message);
      expect(verdicts.value).toHaveLength(Math.min(words.length, 500));
    } finally {
      await engine.dispose();
    }
  }, 600_000);
});

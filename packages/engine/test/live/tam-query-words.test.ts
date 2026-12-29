import { copyFileSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { ServeEngine } from "../../src/index.ts";

// Which words `queryWords` calls used, against a truth read off full parses of the same words with
// PanGloss v0.57.0 on the public tam sample grammar. Skipped when PANGLOSS_BIN or VERN_TEST_TAM is unset.
const bin = process.env.PANGLOSS_BIN;
const tam = process.env.VERN_TEST_TAM;

const WORDS = [
  "சென்றான்",
  "செல்வான்",
  "செல்கிறான்",
  "சென்றாள்",
  "வருவான்",
  "பார்த்தான்",
  "நடந்தான்",
  "ஆடினான்",
  "வீடுகள்",
  "மரங்கள்",
  "அவர்கள்",
  "வீடு",
  "மரம்",
  "hello",
];
const VERBS = WORDS.slice(0, 8);
const TRUTH: [string, string, string[]][] = [
  // The entry of the root செல்.
  ["entry:01a13b0d-e5dc-9486-ae4f-d0b444394d3e", "entry", VERBS.slice(0, 4)],
  ["3SG.M.RAT", "class", VERBS.filter((w) => w !== "சென்றாள்")],
  ["root.class:Verb", "category", VERBS],
  ["PL", "class", ["வீடுகள்", "மரங்கள்", "அவர்கள்"]],
];

describe.skipIf(!bin || !tam)("queryWords on the tam sample", () => {
  it("calls used exactly the words whose parses use an entry, a gloss or a category", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-tam-query-"));
    const copy = join(dir, "tam.fwdata");
    copyFileSync(tam as string, copy);
    cpSync(join(dirname(tam as string), "WritingSystemStore"), join(dir, "WritingSystemStore"), {
      recursive: true,
    });
    const engine = new ServeEngine({ command: bin as string, readyTimeoutMs: 120_000 });
    try {
      expect(await engine.loadProject(copy)).toEqual({ ok: true, value: undefined });
      for (const [token, kind, used] of TRUTH) {
        const r = await engine.queryWords(
          { version: "motif.query.v2", from: "wordforms", where: { morph: token } },
          WORDS,
        );
        if (!r.ok) throw new Error(r.error.message);
        expect(r.value.members).toMatchObject([{ kind, status: "followed" }]);
        expect(
          r.value.rows.filter((x) => x.answer === "used").map((x) => x.wordform),
          token,
        ).toEqual(used);
        expect(r.value.rows.at(-1)?.answer, "a word in another script").toBe("ignored");
      }
    } finally {
      await engine.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

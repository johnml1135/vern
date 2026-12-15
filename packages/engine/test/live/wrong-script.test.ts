import { copyFileSync, cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ServeEngine, SpellEngine, utf16Range } from "../../src/index.ts";

// Integration (#198, #448): the pinned PanGloss on the public tam sample grammar, answering what vern builds on:
// foreignLetters with code-point positions, the refusal of a word over 64 characters, and what PanGloss says of a
// whole English word in a Tamil project (why the prescreen of #353 stays until PanGloss can say "another language").
// The tam sample has no look-alike letters of another script, so `wrong-script` itself is covered by the unit tests
// (hand-written replies in the shape of the v0.42.0 protocol) and was probed on a Latin-script grammar.
const bin = process.env.PANGLOSS_BIN;
const tam = process.env.VERN_TEST_TAM;

describe.skipIf(!bin || !tam)(
  "wrong-script letters and long words on the tam sample (#198, #448)",
  () => {
    it("names foreign letters by code point, refuses a long word, and keeps serving after it", async () => {
      const dir = mkdtempSync(join(tmpdir(), "vern-wrong-script-"));
      const copy = join(dir, "tam.fwdata");
      copyFileSync(tam as string, copy);
      try {
        cpSync(join(tam as string, "..", "WritingSystemStore"), join(dir, "WritingSystemStore"), {
          recursive: true,
        });
      } catch {
        // optional
      }
      const engine = new ServeEngine({ command: bin as string, readyTimeoutMs: 120_000 });
      try {
        const loaded = await engine.loadProject(copy);
        if (!loaded.ok) throw new Error(loaded.error.message);
        const tamil = "சென்றான்";
        // Latin x after Tamil letters; an English word wholly in another script.
        const mixed = "செல்x";
        const english = "hello";
        const verdicts = await engine.check([tamil, mixed, english]);
        if (!verdicts.ok) throw new Error(verdicts.error.message);
        const [ok, m, e] = verdicts.value;
        expect(ok?.status).toBe("accepted");
        // `at` counts code points: the x is the fifth (index 4), and in a BMP-only word that is unit 4.
        expect(m).toMatchObject({
          status: "incomplete",
          limits: ["invalid_shape"],
          foreignLetters: [{ at: 4, letter: "x", script: "Latn" }],
        });
        expect(utf16Range(mixed, 4, "x")).toEqual({ start: 4, end: 5 });
        // The recorded answer for a whole English word: every letter is named foreign and the word is not wrong-script.
        // PanGloss has no field that says "this is another language", so vern's prescreen cannot be deleted.
        expect(e?.status).toBe("incomplete");
        expect(e?.foreignLetters?.map((l) => l.letter)).toEqual([..."hello"]);

        // A word over 64 characters is PanGloss's bad_request, not vern's rule, and the serve goes on answering.
        const spell = new SpellEngine(engine);
        const long = await spell.suggestions("k".repeat(70));
        expect(long).toMatchObject({ kind: "error", error: { code: "bad_request" } });
        expect(await spell.suggestions("k".repeat(70))).toMatchObject({ kind: "error" });
        const after = await engine.check([tamil, "k".repeat(70)]);
        expect(after.ok && after.value[0]?.status).toBe("accepted");
        expect(after.ok && after.value[1]?.status).not.toBe("accepted");
        const fine = await spell.suggestions(mixed);
        expect(fine.kind).not.toBe("error");
      } finally {
        await engine.dispose();
      }
    }, 600_000);
  },
);

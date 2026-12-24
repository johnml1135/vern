// A dictionary whose language tag names no script leaves a word in another script alone: PanGloss's `check` answers
// `other-script` for it (PanGloss#1527), which is why Vern screens no such word itself (vern#524).
// VERN_TEST_TAM is the public tam sample's project .fwdata; skipped when it or PANGLOSS_BIN is unset.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ServeEngine } from "../../src/index.ts";

const bin = process.env.PANGLOSS_BIN;
const tam = process.env.VERN_TEST_TAM;

describe.skipIf(!bin || !tam)("A dictionary and a word in another script (#524)", () => {
  it("answers other-script, not misspelled", { timeout: 120_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-dictionary-script-"));
    const prefix = join(dir, "en");
    writeFileSync(`${prefix}.aff`, "SET UTF-8\n");
    writeFileSync(`${prefix}.dic`, "3\nwrong\nword\nhello\n");
    writeFileSync(`${prefix}.pgdict.json`, '{"version":"1","licence":"test"}\n');
    const engine = new ServeEngine({
      command: bin as string,
      readyTimeoutMs: 90_000,
      dictionaryFlag: true,
      dictionaries: () => [{ language: "en", prefix, origin: "user" }],
    });
    try {
      const loaded = await engine.loadProject(tam as string);
      if (!loaded.ok) throw new Error(loaded.error.message);
      const checked = await engine.check(["привет", "hello", "helo"], { languages: ["en"] });
      if (!checked.ok) throw new Error(checked.error.message);
      expect(checked.value.map((v) => v.status)).toEqual([
        "other-script",
        "accepted",
        "misspelled",
      ]);
    } finally {
      await engine.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

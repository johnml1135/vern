import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { factsOfClass, ServeEngine } from "@vern/engine";
import { afterAll, describe, expect, it } from "vitest";
import { addPatternEntry, PATTERN } from "../test/fixtures/pattern-entry.ts";
import { RootFinderController } from "./root-finder-controller.ts";

// #281: the Root finder end to end on the real engine. The public tam sample has no lexical pattern entry, so
// PanGloss answers "unavailable" (the integration suite asserts exactly that). Here a COPY of the sample project gets
// a `[Any]*` noun entry (test/fixtures/pattern-entry.ts; the sample itself is not changed) and the real controller
// runs against the pinned PanGloss: proposals, Accept (roots file + `lexicon`) and the re-check. Needs
//   PANGLOSS_BIN=<pinned pangloss>  VERN_TEST_TAM=<the sample's project .fwdata>   (scripts/fetch-sample.mjs)
const bin = process.env.PANGLOSS_BIN;
const tam = process.env.VERN_TEST_TAM;

/** Words made of syllables the sample's lexicon does not have, with the plural and case endings the grammar parses. */
const STEMS = ["பொலிகம", "தருவகம", "நிலவரம்"];
const ENDINGS = ["", "கள்"];

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function copyProject(withPattern: boolean): { fwdata: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "vern-rf-live-"));
  dirs.push(dir);
  const fwdata = join(dir, "tam.fwdata");
  copyFileSync(tam as string, fwdata);
  const store = join(dirname(tam as string), "WritingSystemStore");
  if (existsSync(store)) cpSync(store, join(dir, "WritingSystemStore"), { recursive: true });
  if (withPattern) addPatternEntry(fwdata);
  return { fwdata, dir };
}

async function rootFinder(fwdata: string, workspace: string) {
  const engine = new ServeEngine({
    command: bin as string,
    readyTimeoutMs: 120_000,
    stemsBatch: true,
  });
  const loaded = await engine.loadProject(fwdata);
  if (!loaded.ok) throw new Error(loaded.error.message);
  const words = STEMS.flatMap((s) => ENDINGS.map((e) => s + e));
  const c = new RootFinderController({
    projects: () => [{ project: fwdata, label: "Tamil" }],
    sharedLabel: () => "Tamil",
    defaultProject: () => fwdata,
    prepare: async () => ({
      ok: true,
      value: words.map((w, i) => factsOfClass(w, 10 - i, "unknown")),
    }),
    engine: async () => ({ ok: true, value: engine }),
    store: () => ({
      ok: true,
      value: { workspaceDir: workspace, lang: "ta", grammarName: "tam", glossLanguage: "en" },
    }),
    ignore: async () => true,
    accepted: () => {},
    lexiconRefusal: () => undefined,
    lexiconTaken: () => {},
    changed: () => {},
    log: () => {},
  });
  return { engine, c, words };
}

describe.skipIf(!bin || !tam)(
  "the Root finder on a tam sample copy with a lexical pattern entry (#281)",
  () => {
    it("without the entry the sample proposes from its wildcard roots (v0.39.32 and later); with it, rows appear, Accept writes them and the words parse", async () => {
      // The sample as shipped: no pattern entry.
      const plain = copyProject(false);
      const none = await rootFinder(plain.fwdata, join(plain.dir, "ws"));
      try {
        await none.c.open();
        await none.c.run();
        expect(none.c.state().rows.length).toBeGreaterThan(0);
        expect(none.c.state().notes.join()).not.toContain("can't propose roots");
      } finally {
        await none.engine.dispose();
      }

      // The same project with the pattern entry added to the copy.
      const withEntry = copyProject(true);
      const workspace = join(withEntry.dir, "ws");
      mkdirSync(workspace);
      const { engine, c, words } = await rootFinder(withEntry.fwdata, workspace);
      try {
        const before = await engine.check(words);
        expect(before.ok && before.value.every((v) => v.status !== "accepted")).toBe(true);
        await c.open();
        await c.run();
        const s = c.state();
        expect(s.status).toBe("done");
        expect(s.error).toBeUndefined();
        expect(s.notes).toEqual([]);
        expect(s.rows.length).toBeGreaterThan(0);
        expect(s.progress.done).toBe(words.length);
        // The guessed stems are what the word shows, in the pattern entry's class.
        const row = s.rows.find((r) => STEMS.includes(r.stem));
        expect(row, `rows: ${JSON.stringify(s.rows.map((r) => r.stem))}`).toBeDefined();
        if (!row) return;

        const accepted = await c.accept(withEntry.fwdata, [{ key: row.key, gloss: "test root" }]);
        expect(accepted).toEqual({ ok: true, value: 1 });
        const roots = readFileSync(join(workspace, ".pangloss", "roots.ta.json"), "utf8");
        expect(roots).toContain(row.stem);
        // The re-check: the words the row explained parse now, and no row shows them.
        const after = c.state();
        for (const w of row.words) {
          expect(after.rows.flatMap((r) => r.words.map((x) => x.word))).not.toContain(w.word);
        }
        const check = await engine.check(row.words.map((w) => w.word));
        expect(check.ok && check.value.every((v) => v.status === "accepted")).toBe(true);
        // The pattern entry is the copy's: its name is in the copy and not in the sample.
        expect(readFileSync(withEntry.fwdata, "utf8")).toContain(PATTERN.form);
        expect(readFileSync(tam as string, "utf8")).not.toContain(PATTERN.form);
      } finally {
        await engine.dispose();
      }
    }, 300_000);
  },
);

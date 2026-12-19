import { copyFileSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ServeEngine, supportsOp, utf8OffsetsToUtf16 } from "../../src/index.ts";

// Live integration test on the public tam sample grammar.
// Skipped when PANGLOSS_BIN or VERN_TEST_TAM is unset.
const bin = process.env.PANGLOSS_BIN;
const tam = process.env.VERN_TEST_TAM;

describe.skipIf(!bin || !tam)("templates & generate on tam sample (vern#292)", () => {
  async function setup() {
    const dir = mkdtempSync(join(tmpdir(), "vern-tam-buildword-"));
    const source = tam as string;
    const copy = join(dir, "tam.fwdata");
    copyFileSync(source, copy);
    try {
      cpSync(join(source, "..", "WritingSystemStore"), join(dir, "WritingSystemStore"), {
        recursive: true,
      });
    } catch {
      // Optional WritingSystemStore
    }
    const engine = new ServeEngine({ command: bin as string, readyTimeoutMs: 120_000 });
    const loaded = await engine.loadProject(copy);
    if (!loaded.ok) throw new Error(loaded.error.message);
    return {
      engine,
      cleanup: async () => {
        await engine.dispose();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  }

  it("looks up செல் + past + 3SG.M via templates and lexiconSearch, generates சென்றான் with morphSpans", async () => {
    const { engine, cleanup } = await setup();
    try {
      expect(supportsOp(engine, "templates")).toBe(true);
      expect(supportsOp(engine, "generate")).toBe(true);

      // 1. Find root செல் ('go') via lexiconSearch
      const roots = await engine.lexiconSearch("செல்", { kind: "root" });
      if (!roots.ok) throw new Error(roots.error.message);
      const goRoot = roots.value.rows.find((r) => r.gloss === "go");
      expect(goRoot?.entryGuid).toBeTruthy();
      expect(goRoot?.msaGuid).toBeTruthy();
      expect(goRoot?.category).toBe("v");

      // 2. Fetch inflectional templates for verb ('v')
      const tmpls = await engine.templates(goRoot?.category);
      if (!tmpls.ok) throw new Error(tmpls.error.message);
      expect(tmpls.value.pos?.abbreviation).toBe("v");
      const tv = tmpls.value.templates.find((t) => t.name === "T-V");
      expect(tv).toBeDefined();
      const medialTense = tv?.slots.find((s) => s.name === "medial-tense");
      const terminalPng = tv?.slots.find((s) => s.name === "terminal-PNG");
      expect(medialTense).toBeDefined();
      expect(terminalPng).toBeDefined();

      // Pick PST (-ன / -ட / -ற / -த) from medial-tense and 3SG.M (-ான்) from terminal-PNG
      const pstAffix = medialTense?.affixes.find(
        (a) => a.gloss === "PST" && a.forms.includes("-ற"),
      );
      const m3Affix = terminalPng?.affixes.find(
        (a) => a.gloss?.startsWith("3SG.M") && a.forms.includes("-ான்"),
      );
      expect(pstAffix?.entryGuid).toBeTruthy();
      expect(pstAffix?.msaGuid).toBeTruthy();
      expect(m3Affix?.entryGuid).toBeTruthy();
      expect(m3Affix?.msaGuid).toBeTruthy();

      // 3. Generate சென்றான் (generate takes outermost-to-innermost order: [3SG.M, PST])
      const gen = await engine.generate({
        root: {
          entryGuid: goRoot?.entryGuid as string,
          msaGuid: goRoot?.msaGuid as string,
          msaClass: "MoStemMsa",
        },
        morphemes: [
          {
            entryGuid: m3Affix?.entryGuid as string,
            msaGuid: m3Affix?.msaGuid as string,
            msaClass: "MoInflAffMsa",
          },
          {
            entryGuid: pstAffix?.entryGuid as string,
            msaGuid: pstAffix?.msaGuid as string,
            msaClass: "MoInflAffMsa",
          },
        ],
        trace: true,
        attestedWords: ["சென்றான்"],
      });
      if (!gen.ok) throw new Error(gen.error.message);
      expect(gen.value.complete).toBe(true);

      const hitSeed = gen.value.seeds.find((s) => s.surfaces.length > 0);
      expect(hitSeed).toBeDefined();
      expect(hitSeed?.allomorphs[0]?.shape).toBe("சென்");
      const surf = hitSeed?.surfaces[0];
      expect(surf?.surface).toBe("சென்றான்");
      expect(surf?.attested).toBe(true);
      expect(surf?.steps?.length).toBeGreaterThanOrEqual(2);

      // Verify morphSpans tile the NFD surface cleanly
      const spans = surf?.morphSpans?.[0];
      expect(spans).toBeDefined();
      expect(spans?.unattributed).toEqual([]);
      const nfd = surf?.normalized ?? (surf?.surface as string);
      const itemText = (item: number) => {
        const ms = spans?.morphemes.find((m) => m.item === item);
        const offsets =
          ms?.spans?.map((r) => r.offsets).filter((o): o is [number, number] => o !== null) ?? [];
        const u16 = utf8OffsetsToUtf16(
          nfd,
          offsets.map(([start, end]) => ({ start, end })),
        );
        return u16.map((u) => nfd.slice(u.start, u.end)).join("");
      };
      expect(itemText(0)).toBe("சென்"); // root
      expect(itemText(1)).toBe("ான்"); // 3SG.M (morphemes[0])
      expect(itemText(2)).toBe("ற"); // PST (morphemes[1])
      console.log("[tam-build-word] surface:", surf?.surface, "spans:", [
        itemText(0),
        itemText(2),
        itemText(1),
      ]);
    } finally {
      await cleanup();
    }
  }, 120_000);
});

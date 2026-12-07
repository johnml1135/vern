import { ServeEngine } from "@vern/engine";
import { ProjectIndex } from "@vern/fieldworks";
import { describe, expect, it } from "vitest";
import { AnalysisController } from "./analysis-controller.ts";
import { hoverMarkdown } from "./hover-text.ts";

// Needs the real binary and a COPY of the swh project (never the original):
//   PANGLOSS_BIN=.../pangloss-linux-x64 VERN_TEST_SWH=/tmp/claude-1000/vern-live/swh.fwdata
const bin = process.env.PANGLOSS_BIN;
const swh = process.env.VERN_TEST_SWH;

describe.skipIf(!bin || !swh)("live swh analysis and entry cards", () => {
  it("analyzes three words and builds their cards from the project index", async () => {
    const engine = new ServeEngine({ command: bin as string, readyTimeoutMs: 120_000 });
    try {
      expect(await engine.loadProject(swh as string)).toEqual({ ok: true, value: undefined });
      const index = await ProjectIndex.build(swh as string);
      const controller = new AnalysisController({
        analyzer: async () => engine,
        grammarKey: () => swh,
        onChange: () => {},
      });
      const full = async (w: string) => {
        const a = await controller.analyze(w, "full");
        if (!a) throw new Error(`no analysis for ${w}`);
        return a;
      };

      const ninaenda = await full("ninaenda");
      expect(ninaenda.status).toBe("ok");
      const morphs = ninaenda.analyses[0]?.morphs ?? [];
      expect(morphs.map((m) => m.gloss)).toEqual(["SM.1SG", "PRS", "walk", "IND"]);
      for (const m of morphs) {
        // Every morph resolves to an entry; its sense and allomorph are the ones the parse used.
        const entry = index.entry(m.entryId);
        expect(entry, `entry for ${m.form}`).toBeDefined();
        expect(entry?.senses.map((s) => s.id)).toContain(m.senseId);
        expect(entry?.allomorphs.map((a) => a.id)).toContain(m.formId);
      }
      const stem = index.entry(morphs[2]?.entryId ?? "");
      expect(stem?.allomorphs.map((a) => a.form.swh)).toEqual(
        expect.arrayContaining(["end", "kwend"]),
      );

      const kitabu = await full("kitabu");
      expect(kitabu.analyses).toHaveLength(2);
      const md = hoverMarkdown(kitabu, (id) => index.entry(id), index.ws(), "command:x");
      expect(md).toContain("parsed (2)");
      expect(md).toContain("2. ");

      const odd = await full("xqzvk");
      expect(odd.status).toBe("invalid-shape");
      expect(hoverMarkdown(odd, () => undefined, index.ws(), "command:x")).toContain(
        "not in alphabet",
      );
    } finally {
      await engine.dispose();
    }
  }, 180_000);
});

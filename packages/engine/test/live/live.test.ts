import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { ServeEngine } from "../../src/index.ts";

// Runs only when PANGLOSS_BIN points at a real pangloss binary (see AGENTS.md).
const bin = process.env.PANGLOSS_BIN;

describe.skipIf(!bin)("live pangloss", () => {
  it("advertises the serve interface at the pinned schema", () => {
    const out = execFileSync(bin as string, ["--describe"], { encoding: "utf8" });
    const describe = JSON.parse(out) as {
      interfaces?: { serve?: { schema: string; schemaVersion: number } };
    };
    expect(describe.interfaces?.serve).toMatchObject({
      schema: "pangloss.serve",
      schemaVersion: 4,
    });
  });
});

// Needs a COPY of a project too: VERN_TEST_FWDATA=/tmp/.../Motif-J5-Indonesian.fwdata (never the
// original). The words are Indonesian: one parses (meN- + baca), one does not, one has letters
// outside the alphabet.
const fwdata = process.env.VERN_TEST_FWDATA;

describe.skipIf(!bin || !fwdata)("live ServeEngine", () => {
  it("analyzes three words in full and light mode", async () => {
    const engine = new ServeEngine({ command: bin as string, readyTimeoutMs: 60_000 });
    try {
      expect(await engine.loadProject(fwdata as string)).toEqual({ ok: true, value: undefined });
      expect(engine.state).toMatchObject({ kind: "ready", loadMs: expect.any(Number) });

      const full = async (w: string) => {
        const r = await engine.analyze(w, { detail: "full" });
        if (!r.ok) throw new Error(r.error.message);
        return r.value;
      };
      const light = async (w: string) => {
        const r = await engine.analyze(w, { detail: "light" });
        if (!r.ok) throw new Error(r.error.message);
        return r.value;
      };

      const membaca = await full("membaca");
      expect(membaca.status).toBe("ok");
      expect(membaca.analyses[0]?.morphs.map((m) => [m.headword, m.gloss])).toEqual([
        ["meN", "AV"],
        ["baca", "read"],
      ]);
      expect(await full("waefrathi")).toMatchObject({ status: "no-parse", analyses: [] });
      expect(await full("xqzvk")).toMatchObject({ status: "invalid-shape", analyses: [] });

      expect(await light("membaca")).toMatchObject({
        status: "ok",
        analyses: [],
        signature: "+|mem+?baca",
      });
      expect(await light("waefrathi")).toMatchObject({ status: "no-parse", signature: "-" });
      expect(await light("xqzvk")).toMatchObject({ status: "invalid-shape" });
    } finally {
      await engine.dispose();
    }
  }, 120_000);
});

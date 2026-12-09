import { describe, expect, it } from "vitest";
import { FakeEngine } from "../src/index.ts";

const engine = () =>
  new FakeEngine({
    analyses: {
      bakhanhun: {
        word: "bakhanhun",
        detail: "full",
        status: "ok",
        analyses: [{ id: "analysis-0", index: 0, surface: "ba+khan", morphs: [], guessed: false }],
        capped: false,
        guessed: false,
        workSteps: 1,
        elapsedMs: 0,
      },
    },
    known: ["bakhanhun"],
  });

describe("FakeEngine", () => {
  it("refuses work before a project is loaded", async () => {
    const r = await engine().analyze("bakhanhun");
    expect(r).toMatchObject({ ok: false, error: { code: "not_loaded" } });
  });

  it("analyzes and screens", async () => {
    const e = engine();
    await e.loadProject("/tmp/x.fwdata");
    const a = await e.analyze("bakhanhun");
    expect(a.ok && a.value.analyses.length).toBe(1);
    const z = await e.analyze("zzz");
    expect(z.ok && z.value.status).toBe("no-parse");
    const s = await e.screen([{ kind: "root", id: "x" }], ["bakhanhun", "zzz"]);
    expect(s.ok && s.value.rows.map((r) => r.answer)).toEqual(["no", "no"]); // its one analysis uses no morph "x"
  });
});

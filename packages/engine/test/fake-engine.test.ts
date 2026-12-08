import { describe, expect, it } from "vitest";
import { FakeEngine, type Query } from "../src/index.ts";

const rootQuery = (id: string): Query => ({
  version: "motif.query.v2",
  from: "uses",
  where: {
    and: [
      { field: "target-kind", op: "eq", value: "root" },
      { field: "target", op: "eq", value: id },
    ],
  },
});

const engine = () =>
  new FakeEngine({
    analyses: {
      bakhanhun: {
        word: "bakhanhun",
        detail: "full",
        status: "ok",
        analyses: [
          {
            id: "analysis-0",
            index: 0,
            surface: "ba+khan",
            morphs: [
              {
                form: "khan",
                formWs: "x",
                headword: "khan",
                gloss: "house",
                glossWs: "en",
                kind: "stem",
                guessed: false,
                entryId: "e1",
                formId: "f1",
                msaId: "m1",
              },
            ],
            guessed: false,
          },
        ],
        capped: false,
        guessed: false,
        workSteps: 1,
        elapsedMs: 0,
      },
    },
    entries: { e1: { id: "e1", headword: "khan", senses: [{ gloss: "house" }] } },
    known: ["bakhanhun"],
  });

describe("FakeEngine", () => {
  it("refuses work before a project is loaded", async () => {
    const r = await engine().analyze("bakhanhun");
    expect(r).toMatchObject({ ok: false, error: { code: "not_loaded" } });
  });

  it("analyzes, screens, searches and looks up entries", async () => {
    const e = engine();
    await e.loadProject("/tmp/x.fwdata");
    const a = await e.analyze("bakhanhun");
    expect(a.ok && a.value.analyses.length).toBe(1);
    const z = await e.analyze("zzz");
    expect(z.ok && z.value.status).toBe("no-parse");
    const s = await e.screen(["bakhanhun", "zzz"]);
    expect(s.ok && s.value.map((r) => r.outcome)).toEqual(["yes", "no"]);
    const q = await e.search(rootQuery("e1"));
    expect(q.ok && q.value).toHaveLength(1);
    expect(await e.entry("e1")).toMatchObject({ ok: true });
    expect(await e.entry("zz")).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

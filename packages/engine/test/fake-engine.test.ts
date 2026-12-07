import { describe, expect, it } from "vitest";
import { FakeEngine } from "../src/index.ts";

const engine = () =>
  new FakeEngine({
    analyses: {
      bakhanhun: {
        word: "bakhanhun",
        readings: [{ morphs: [{ form: "ba-", gloss: "PL", category: "pfx", guessed: false }] }],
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
    const a = await e.analyze("bakhanhun zzz");
    expect(a.ok && a.value.map((w) => w.readings.length)).toEqual([1, 0]);
    const s = await e.screen(["bakhanhun", "zzz"]);
    expect(s.ok && s.value.map((r) => r.outcome)).toEqual(["yes", "no"]);
    const q = await e.search({ text: "khan" });
    expect(q.ok && q.value).toHaveLength(1);
    expect(await e.entry("e1")).toMatchObject({ ok: true });
    expect(await e.entry("zz")).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

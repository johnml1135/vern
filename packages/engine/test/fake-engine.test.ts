import { describe, expect, it } from "vitest";
import { type EngineState, emptyDocument, FakeEngine } from "../src/index.ts";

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

  it("analyzes and answers a query", async () => {
    const e = engine();
    await e.loadProject("/tmp/x.fwdata");
    const a = await e.analyze("bakhanhun");
    expect(a.ok && a.value.analyses.length).toBe(1);
    const z = await e.analyze("zzz");
    expect(z.ok && z.value.status).toBe("no-parse");
    const s = await e.queryWords(
      { version: "motif.query.v2", from: "wordforms", where: { morph: "entry:x" } },
      ["bakhanhun", "zzz", "123"],
    );
    // Its one analysis uses no entry "x", and a word with no letter is ignored.
    expect(s.ok && s.value.rows.map((r) => r.answer)).toEqual(["not-used", "not-used", "ignored"]);
  });

  it("emits stable 64-hex inputsStamp across identical calls and changes it when lexicon or known changes", async () => {
    const sig = "sig_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const known = ["bakhanhun"];
    const e = new FakeEngine({
      analyses: {},
      known,
      stems: {
        kitabu: [
          {
            stem: "kitab",
            classes: [
              {
                id: sig,
                pos: { id: "N", label: "N" },
                features: [],
                mpr: [],
                canonicalEncoding: "",
                entryCount: 1,
              },
            ],
            parse: { morphemes: ["kitab"], rootIndex: 0 },
          },
        ],
      },
    });
    const states: EngineState[] = [];
    e.onStateChange((s) => states.push(s));
    await e.loadProject("/tmp/x.fwdata");
    const initialStamp = e.state.kind === "ready" ? e.state.inputsStamp : undefined;
    expect(initialStamp).toMatch(/^[0-9a-f]{64}$/);

    const c1 = await e.checkStamped(["bakhanhun", "kitabu"]);
    const c2 = await e.checkStamped(["bakhanhun", "kitabu"]);
    expect(c1.ok && c1.value.inputsStamp).toBe(initialStamp);
    expect(c2.ok && c2.value.inputsStamp).toBe(initialStamp);

    const doc = {
      ...emptyDocument("G", "fp", null),
      entries: [
        {
          id: "pgl_AAAAAAAAAAAAAAAAAAAAAA",
          stem: "kitab",
          gloss: "",
          signatures: [sig],
          dateCreated: "2026-12-17 00:00:00.000",
          dateModified: "2026-12-17 00:00:00.000",
          authority: "supplied" as const,
          state: "active" as const,
        },
      ],
    };
    const l1 = await e.lexicon(doc);
    expect(l1.ok && l1.value.inputsStamp).toMatch(/^[0-9a-f]{64}$/);
    const afterLexStamp = l1.ok ? l1.value.inputsStamp : undefined;
    expect(afterLexStamp).not.toBe(initialStamp);
    expect(e.state.kind === "ready" ? e.state.inputsStamp : undefined).toBe(afterLexStamp);
    expect(states.at(-1)).toMatchObject({ kind: "ready", inputsStamp: afterLexStamp });

    const c3 = await e.checkStamped(["kitabu"]);
    expect(c3.ok && c3.value.verdicts).toEqual([{ status: "accepted" }]);
    expect(c3.ok && c3.value.inputsStamp).toBe(afterLexStamp);

    // Repeating the same lexicon call keeps the stamp stable and avoids extra state churn.
    const countBefore = states.length;
    const l2 = await e.lexicon(doc);
    expect(l2.ok && l2.value.inputsStamp).toBe(afterLexStamp);
    expect(states.length).toBe(countBefore);

    // Changing data.known changes the stamp too.
    known.push("extra");
    const c4 = await e.checkStamped(["extra"]);
    expect(c4.ok && c4.value.inputsStamp).not.toBe(afterLexStamp);
  });
});

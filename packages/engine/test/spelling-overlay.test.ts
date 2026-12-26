import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ServeEngine } from "../src/index.ts";

// spelling.transcript.jsonl was recorded on the real v0.55.0 binary (scripts/record-transcript.mjs with VERN_SPELLING=1,
// requests in fixtures/requests/spelling.requests.jsonl) on the witness plus the wordforms of SPELLING_MARKS in
// scripts/witness-copy.mjs: PanGloss #1113, the FieldWorks SpellingStatus overlay on `check` and `suggest`. The live
// test replays it against the binary.
const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const fixture = fileURLToPath(new URL("./fixtures/spelling.transcript.jsonl", import.meta.url));
const engines: ServeEngine[] = [];
afterEach(async () => {
  await Promise.all(engines.splice(0).map((e) => e.dispose()));
});

async function load(log: string[] = []): Promise<ServeEngine> {
  const e = new ServeEngine({
    command: process.execPath,
    prefixArgs: [fake],
    readyTimeoutMs: 10_000,
    requestTimeoutMs: 5_000,
    onLog: (l) => log.push(l),
  });
  engines.push(e);
  expect(await e.loadProject(fixture)).toEqual({ ok: true, value: undefined });
  return e;
}

describe("the FieldWorks spelling overlay", () => {
  it("flags a word FieldWorks marks incorrect even though the grammar parses it, and says fieldworks", async () => {
    const e = await load();
    const r = await e.check(["ga", "Ga", "tada", "Tada", "taga", "da", "Da", "ba", "zq", "zzz"]);
    if (!r.ok) throw new Error(r.error.message);
    const [ga, Ga, tada, , taga, da, Da, ba] = r.value;
    // ga parses, but a person marked it incorrect (its lowercase form carries the mark for Ga).
    expect(ga).toMatchObject({ status: "misspelled", source: "fieldworks", form: "written" });
    expect(Ga).toMatchObject({ status: "misspelled", source: "fieldworks", form: "lowercase" });
    expect(taga).toMatchObject({ status: "misspelled", source: "fieldworks" });
    // the conflicting pair: the written mark decides, the lowercase mark is incorrect
    expect(da).toMatchObject({ status: "misspelled", source: "fieldworks" });
    expect(Da).toMatchObject({ status: "accepted", source: "fieldworks", form: "written" });
    // tada fails the grammar, and a person marked it correct
    expect(tada).toMatchObject({ status: "accepted", source: "fieldworks", form: "written" });
    // an undecided mark changes nothing
    expect(ba).toMatchObject({ status: "accepted", source: "grammar" });
  });

  it("never offers a candidate FieldWorks marks incorrect, and accepts a word marked correct", async () => {
    const e = await load();
    const near = await e.suggest("gaa", { maxSuggestions: 10, timeoutMs: 1000 });
    if (!near.ok) throw new Error(near.error.message);
    const words = near.value.suggestions.map((s) => s.word);
    expect(words).toEqual(["Da", "tada", "ba"]);
    // the grammar alone offers ga, taga, ba and da (witness.transcript.jsonl); v0.44.0 also offers Da and tada
    // (marked correct in FieldWorks), while ga, taga and da (marked incorrect) are excluded.
    expect(words).not.toContain("ga");
    expect(words).not.toContain("taga");
    expect(words).not.toContain("da");
    const marked = await e.suggest("ga", { maxSuggestions: 10, timeoutMs: 1000 });
    if (!marked.ok) throw new Error(marked.error.message);
    expect(marked.value.status).toBe("suggestions");
    const correct = await e.suggest("tada", { maxSuggestions: 10, timeoutMs: 1000 });
    expect(correct).toMatchObject({
      ok: true,
      value: { status: "accepted", suggestions: [], acceptedBy: "fieldworks" },
    });
  });

  it("keeps ready.diagnostics with their codes in the state and one log line each", async () => {
    const log: string[] = [];
    const e = await load(log);
    expect(e.state).toMatchObject({ kind: "ready" });
    const codes = e.state.kind === "ready" ? (e.state.diagnostics ?? []).map((d) => d.code) : [];
    expect(codes.sort()).toEqual([
      "fwdata.conflicting-spelling-marks",
      "fwdata.missing-required-field",
      "fwdata.unrecognized-enum-value",
    ]);
    for (const code of codes)
      expect(log.some((l) => l.startsWith("import warning ") && l.includes(code))).toBe(true);
  });
});

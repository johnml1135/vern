// Searching a project with Added stems (vern#592, PanGloss#1582): the screen rules no word out, a parse settles each,
// and the added stem itself is an object the screen's grammar does not hold.
import { describe, expect, it } from "vitest";
import { compileQuery, morphMatches, readingUses } from "../src/search/query.ts";
import { screenMorphemes } from "../src/search/search.ts";
import { mapReadings } from "../src/trace-details.ts";
import type { Morph, QueryStatus, ScreenRow } from "../src/types.ts";

const query = (morph: string) => ({
  version: "motif.query.v2",
  from: "wordforms",
  where: { morph },
});
const absent: QueryStatus = { state: "absent", members: [] };
const screenOf = (answer: ScreenRow["answer"]) => ({
  screen: async (_: unknown, words: string[]) => ({
    ok: true as const,
    value: { status: absent, rows: words.map((wordform, index) => ({ index, wordform, answer })) },
  }),
});

describe("an Added stem as the searched entry", () => {
  it("is sent to the screen as an object that may be absent; a FieldWorks entry is not", () => {
    expect(compileQuery(query("entry:pgl_one"))).toEqual({
      ok: true,
      value: [{ kind: "root", id: "pgl_one", mayBeAbsent: true }],
    });
    expect(compileQuery(query("entry:abc"))).toEqual({
      ok: true,
      value: [{ kind: "root", id: "abc" }],
    });
  });

  it("goes on to the parse when the absent object left words open, and fails when it ruled all out", async () => {
    const open = await screenMorphemes({ engine: screenOf("undecided") }, query("entry:pgl_one"), [
      "a",
    ]);
    expect(open.ok && open.value.rows.map((r) => r.answer)).toEqual(["undecided"]);
    const shut = await screenMorphemes({ engine: screenOf("no") }, query("entry:pgl_one"), ["a"]);
    expect(!shut.ok && shut.error.code).toBe("query_absent");
  });

  it("is used by a reading that names it, and by an override's entry", () => {
    const reply = mapReadings("w", {
      status: "ok",
      analyses: [
        {
          morphs: [{ form: null, msa: null, suppliedEntry: "pgl_one", overridesEntry: "official" }],
        },
      ],
    });
    if (!reply.ok) throw new Error(reply.error.message);
    const reading = reply.value.readings[0] ?? [];
    const none = () => undefined;
    for (const id of ["pgl_one", "official"])
      expect(readingUses(reading, [{ kind: "root", id }], none), id).toBe(true);
    expect(readingUses(reading, [{ kind: "root", id: "pgl_two" }], none)).toBe(false);
    const traced = { entryId: "", msaId: "", suppliedEntry: "pgl_one" } as Morph;
    expect(morphMatches(traced, { kind: "root", id: "pgl_one" })).toBe(true);
    expect(morphMatches(traced, { kind: "root", id: "pgl_two" })).toBe(false);
  });

  it("fails as a removed entry does when it names a stem that is no longer added, others still being", async () => {
    const deps = { engine: screenOf("undecided"), addedStems: new Set(["pgl_two"]) };
    const gone = await screenMorphemes(deps, query("entry:pgl_one"), ["a"]);
    expect(!gone.ok && gone.error.code).toBe("query_absent");
    const held = await screenMorphemes(deps, query("entry:pgl_two"), ["a"]);
    expect(held.ok).toBe(true);
  });
});

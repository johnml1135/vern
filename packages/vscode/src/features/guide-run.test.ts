import { readFileSync } from "node:fs";
import { FakeEngine, noOmissions, type SourceFile, type WorkspaceDeps } from "@vern/engine";
import { parse, readGuide } from "@vern/fwmd";
import { describe, expect, test } from "vitest";
import { runGuideChecks } from "./guide-checks.ts";
import { runGuideQueries } from "./guide-queries.ts";
import { guideLenses, readGuideLenses, runPlan, startEngines } from "./guide-run.ts";

const P = "/cache/ind.fwdata";
const catalog = [{ project: P, vernacular: ["id"] }];
const EXAMPLE = "```{.gloss}\n\\tx  membaca\n\\mb  mem-baca\n\\ge  AV-read\n```";
const query = (run: string, id = "q") => `\`\`\`motif-query\nid: ${id}\nrun: ${run}\n\`\`\``;
const WORDS = "motif query words --where 'morph(entry:E1)'";
const CORPUS = "motif query corpus forms --group-by parse.state";
const guide = (blocks: string, vernacular = "id") =>
  `---\nfwmd: 1\nanalysis: "en"\nvernacular: "${vernacular}"\n---\n\n${blocks}\n`;

describe("runPlan", () => {
  test("a Guide with an example and a runnable query needs the project of its language", () => {
    const doc = parse(guide(`${EXAMPLE}\n\n${query(WORDS)}`));
    expect(runPlan(doc, catalog, P)).toEqual({ state: "ready", projects: [P] });
  });

  test("a Guide whose only examples sit in list items, or in a group, still needs the project of its language (#331)", () => {
    const inItem = `- An item:\n\n  ${EXAMPLE.split("\n").join("\n  ")}`;
    expect(runPlan(parse(guide(inItem)), catalog, P)).toEqual({ state: "ready", projects: [P] });
    const inGroup = `::: {.example}\n\n${EXAMPLE}\n\n:::`;
    expect(runPlan(parse(guide(inGroup)), catalog, P)).toEqual({ state: "ready", projects: [P] });
  });

  test("a Guide with nothing Vern runs needs no engine (a Motif corpus query is not run)", () => {
    expect(runPlan(parse(guide(query(CORPUS))), catalog, P)).toEqual({ state: "nothing" });
    expect(runPlan(parse(guide("Just text.")), catalog, P)).toEqual({ state: "nothing" });
  });

  test("no project open, and no project with the Guide's language, are told apart", () => {
    const doc = parse(guide(EXAMPLE));
    expect(runPlan(doc, [], undefined)).toEqual({ state: "no-project" });
    expect(runPlan(parse(guide(EXAMPLE, "ta")), catalog, undefined)).toEqual({
      state: "no-grammar",
    });
  });
});

describe("the plan and the run choose the same project", () => {
  test("runPlan's projects are the ones the checks and queries use (one routing rule)", async () => {
    const A = "/cache/a.fwdata";
    const B = "/cache/b.fwdata";
    const two = [
      { project: A, vernacular: ["id"] },
      { project: B, vernacular: ["ta"] },
    ];
    const text = guide(`${EXAMPLE}\n\n${query(WORDS)}`, "ta");
    const doc = parse(text);
    const asked: string[] = [];
    await runGuideChecks(doc, {
      signal: new AbortController().signal,
      catalog: two,
      defaultProject: A,
      loadedEngine: (p) => {
        asked.push(p);
        return undefined;
      },
      indexOf: () => undefined,
    });
    await runGuideQueries(doc, {
      catalog: two,
      defaultProject: A,
      loadedDeps: (p) => {
        asked.push(p);
        return undefined;
      },
      corpus: async () => undefined,
      signal: new AbortController().signal,
    });
    expect(new Set(asked)).toEqual(new Set(["/cache/b.fwdata"]));
    expect(runPlan(doc, two, A)).toEqual({ state: "ready", projects: [B] });
  });
});

describe("starting from the Guide", () => {
  const membaca = {
    word: "membaca",
    detail: "full",
    status: "ok",
    capped: false,
    guessed: false,
    workSteps: 0,
    elapsedMs: 0,
    analyses: [
      {
        id: "a",
        index: 0,
        surface: "membaca",
        guessed: false,
        morphs: [
          { form: "meⁿ", headword: "meN", gloss: "AV", entryId: "e2" },
          { form: "baca", headword: "baca", gloss: "read", entryId: "e1" },
        ],
      },
    ],
  } as never;
  const files: SourceFile[] = [{ path: "a.txt", text: "membaca" }];

  test("with no engine loaded the checks and queries are not run; after the action starts it they are", async () => {
    const text = guide(`${EXAMPLE}\n\n${query(WORDS)}`);
    const doc = parse(text);
    const loaded = new Map<string, FakeEngine>();
    const checkDeps = {
      catalog,
      defaultProject: P,
      loadedEngine: (p: string) => loaded.get(p),
      indexOf: () => undefined,
    };
    const queryDeps = {
      catalog,
      defaultProject: P,
      loadedDeps: (p: string): WorkspaceDeps | undefined => {
        const engine = loaded.get(p);
        return engine
          ? {
              engine,
              lexicon: {
                msasByGloss: () => [],
                stemMsasByCategory: () => [],
                classToken: () => undefined,
                entryOfForm: () => undefined,
              },
            }
          : undefined;
      },
      corpus: async () => ({ files, omitted: noOmissions(), sources: () => ({ default: "id" }) }),
      signal: new AbortController().signal,
    };

    expect(
      (await runGuideChecks(doc, { ...checkDeps, signal: new AbortController().signal })).state,
    ).toBe("engine-not-loaded");
    expect((await runGuideQueries(doc, queryDeps))[0]).toMatchObject({
      state: "not-loaded",
      reason: "engine-not-loaded",
    });

    const plan = runPlan(doc, catalog, P);
    expect(plan.state).toBe("ready");
    const outcome = await startEngines(plan.state === "ready" ? plan.projects : [], async (p) => {
      const e = new FakeEngine({ analyses: { membaca }, known: ["membaca"] });
      await e.loadProject(p);
      loaded.set(p, e);
      return true;
    });
    expect(outcome).toEqual({ started: [P], failed: [] });

    expect(
      (await runGuideChecks(doc, { ...checkDeps, signal: new AbortController().signal })).state,
    ).toBe("checked");
    expect((await runGuideQueries(doc, queryDeps))[0]?.state).toBe("done");
  });

  test("a project that does not start is reported as failed, and the others still start", async () => {
    const outcome = await startEngines(["a", "b"], async (p) => p === "a");
    expect(outcome).toEqual({ started: ["a"], failed: ["b"] });
  });
});

describe("guideLenses", () => {
  const text = guide(
    `${EXAMPLE}\n\n${query(WORDS, "w")}\n\n${query(CORPUS, "c")}\n\n${query(WORDS, "w2")}`,
  );
  const doc = parse(text);
  const lines = text.split("\n");

  test("Run checks on the first line, Run query above each query Vern runs, none above a corpus query", () => {
    const lenses = guideLenses(text, doc);
    expect(lenses.map((l) => [l.kind, l.title])).toEqual([
      ["checks", "$(play) Run checks"],
      ["query", "$(play) Run query"],
      ["query", "$(play) Run query"],
    ]);
    expect(lenses[0]?.line).toBe(0);
    const above = lenses.slice(1).map((l) => lines[l.line]);
    expect(above).toEqual(["```motif-query", "```motif-query"]);
    expect(lines[(lenses[1]?.line ?? 0) + 1]).toBe("id: w");
    expect(lines[(lenses[2]?.line ?? 0) + 1]).toBe("id: w2");
  });

  test("a query's last result is on its lens", () => {
    const [, first] = guideLenses(text, doc, [
      {
        block: 1,
        state: "done",
        counts: { confirmed: 4, maybe: 1, undecided: 0, no: 9 },
        hits: [],
        hitsOmitted: 0,
        project: P,
        files: 1,
        wordforms: 1,
        truncated: false,
        readErrors: 0,
      } as never,
    ]);
    expect(first?.title).toBe("$(play) Run query: 4 confirmed, 1 maybe, 0 undecided");
  });

  test("a Guide with nothing to run has no lens", () => {
    const t = guide(query(CORPUS));
    expect(guideLenses(t, parse(t))).toEqual([]);
  });
});

describe("readGuideLenses on a whole-Guide export", () => {
  test("the Run query lens sits on the fence's line in the file, not on a line of the converted text", () => {
    const text = readFileSync(
      new URL("../../../fwmd/test/guides/export-small.fw.md", import.meta.url),
      "utf8",
    );
    const read = readGuide(text, {});
    const fence = text.split("\n").findIndex((l) => l.startsWith("```motif-query"));
    expect(fence).toBeGreaterThan(0);
    const lenses = readGuideLenses(read);
    const query = lenses.find((l) => l.kind === "query");
    expect(query?.line).toBe(fence);
    // The converted text puts the same fence on another line: mapping is what makes the lens land.
    const unmapped = guideLenses(read.text, read.document).find((l) => l.kind === "query");
    expect(unmapped?.line).not.toBe(fence);
    expect(lenses.find((l) => l.kind === "checks")?.line).toBe(0);
  });
});

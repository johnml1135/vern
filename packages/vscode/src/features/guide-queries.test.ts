import {
  FakeEngine,
  type Lexicon,
  type Morph,
  noOmissions,
  type SourceFile,
  type WorkspaceDeps,
} from "@vern/engine";
import { parse } from "@vern/fwmd";
import { describe, expect, test, vi } from "vitest";
import { queryLine, queryProblems } from "./guide-problems.ts";
import {
  GuideQueryRuns,
  guideQueriesReply,
  MAX_QUERIES,
  type QueryCorpus,
  type QueryRunDeps,
  runGuideQueries,
  scopeOfPreview,
  searched,
} from "./guide-queries.ts";

/** A scope that is never cancelled, for tests that do not cancel. */
const NEVER = new AbortController().signal;

const P = "/cache/ind.fwdata";
const noLexicon: Lexicon = {
  msasByGloss: () => [],
  stemMsasByCategory: () => [],
  classToken: () => undefined,
  // The fixture names each entry's form `f-<entry>`.
  entryOfForm: (f) => (f.startsWith("f-") ? f.slice(2) : undefined),
};

const morph = (entryId: string): Morph => ({
  form: "ba",
  formWs: "id",
  headword: "ba",
  gloss: "g",
  glossWs: "en",
  kind: "stem",
  guessed: false,
  entryId,
  formId: `f-${entryId}`,
  msaId: "m",
});
const analysis = (word: string, entryId: string) => ({
  word,
  detail: "full" as const,
  status: "ok" as const,
  analyses: [{ id: "a", index: 0, surface: word, morphs: [morph(entryId)], guessed: false }],
  capped: false,
  guessed: false,
  workSteps: 1,
  elapsedMs: 0,
});

async function loaded(screen?: "refused"): Promise<WorkspaceDeps> {
  const engine = new FakeEngine({
    analyses: { bamoso: analysis("bamoso", "E1"), kitabu: analysis("kitabu", "E2") },
    known: ["bamoso", "kitabu", "bahanu"],
    ...(screen ? { screen } : {}),
  });
  await engine.loadProject(P);
  return { engine, lexicon: noLexicon };
}

const guide = (blocks: string, vernacular = "id") =>
  parse(`---\nfwmd: 1\nanalysis: "en"\nvernacular: "${vernacular}"\n---\n\n${blocks}\n`);
const query = (run: string, id = "q") => `\`\`\`motif-query\nid: ${id}\nrun: ${run}\n\`\`\``;

const files: SourceFile[] = [{ path: "a.txt", text: "bamoso kitabu bahanu bamoso" }];
const corpusOf = (): QueryCorpus => ({
  files,
  omitted: noOmissions(),
  sources: () => ({ default: "id" }),
});

function deps(over: Partial<QueryRunDeps> & { search?: WorkspaceDeps | undefined } = {}): {
  d: QueryRunDeps;
  corpus: ReturnType<typeof vi.fn>;
  loadedDeps: ReturnType<typeof vi.fn>;
} {
  const corpus = vi.fn(async () => corpusOf());
  const loadedDeps = vi.fn(() => over.search);
  return {
    d: {
      catalog: [{ project: P, vernacular: ["id"] }],
      defaultProject: P,
      loadedDeps,
      corpus,
      ...over,
    } as QueryRunDeps,
    corpus,
    loadedDeps,
  };
}
const run = (blocks: string, d: QueryRunDeps, vernacular?: string) =>
  runGuideQueries(guide(blocks, vernacular), { ...d, signal: new AbortController().signal });

describe("runGuideQueries (#14)", () => {
  test("runs the block through the search and counts every answer", async () => {
    const { d } = deps({ search: await loaded() });
    const [r] = await run(query("motif query words --where 'morph(entry:E1)'"), d);
    expect(r).toMatchObject({
      block: 0,
      state: "done",
      project: P,
      query: "morph(entry:E1)",
      // bahanu is undecided by the fake's screen; the confirming parse settles it as no-parse, so it counts as no.
      counts: { confirmed: 1, maybe: 0, undecided: 0, no: 2 },
    });
    expect(
      r?.state === "done" && r.hits.map((h) => [h.wordform, h.answer, h.occurrences, h.reason]),
    ).toEqual([["bamoso", "confirmed", 2, undefined]]);
  });

  test("a run line vern cannot compile is an error by name, and nothing else is touched", async () => {
    const { d, corpus, loadedDeps } = deps({ search: await loaded() });
    const out = await run(
      [
        query("motif query words --where 'morph(entry:E1)' --group letters.dropped", "a"),
        query("motif query words", "b"),
        "```motif-query\nid: c\n```",
      ].join("\n\n"),
      d,
    );
    expect(out.map((r) => r.state)).toEqual(["error", "error", "error"]);
    expect(out[0]).toMatchObject({ code: "unsupported_query" });
    expect(out[0]?.state === "error" && out[0].message).toMatch(/--group/);
    expect(out[2]?.state === "error" && out[2].message).toMatch(/no run/);
    expect(corpus).not.toHaveBeenCalled();
    expect(loadedDeps).not.toHaveBeenCalled();
  });

  test("a query the search cannot compile is an error state, not a skip", async () => {
    const { d } = deps({ search: await loaded() });
    const [r] = await run(query("motif query words --where 'morph(form:ba)'"), d);
    expect(r).toMatchObject({ state: "error", code: "unsupported_query" });
  });

  test("a screen that refuses the query is `refused` with its message", async () => {
    const { d } = deps({ search: await loaded("refused") });
    const [r] = await run(query("motif query words --where 'morph(entry:E1)'"), d);
    expect(r).toMatchObject({ state: "refused", code: "query_refused" });
  });

  test("an engine that is not loaded is `engine-not-loaded`, and no file is read", async () => {
    const { d, corpus } = deps({ search: undefined });
    const [r] = await run(query("motif query words --where 'morph(entry:E1)'"), d);
    expect(r).toMatchObject({ state: "not-loaded", reason: "engine-not-loaded", project: P });
    expect(corpus).not.toHaveBeenCalled();
  });

  test("no project open, and a Guide language no project has", async () => {
    const none = deps({ catalog: [] });
    expect(
      (await run(query("motif query words --where 'morph(entry:E1)'"), none.d))[0],
    ).toMatchObject({
      state: "not-loaded",
      reason: "no-project",
    });
    const other = deps({ search: await loaded() });
    expect(
      (await run(query("motif query words --where 'morph(entry:E1)'"), other.d, "swh"))[0],
    ).toMatchObject({ state: "not-loaded", reason: "no-grammar" });
    // The open project's grammar never answers for a language it does not have.
    expect(other.loadedDeps).not.toHaveBeenCalled();
    expect(other.corpus).not.toHaveBeenCalled();
  });

  test("reads the files once for all blocks, and runs only the first MAX_QUERIES", async () => {
    const { d, corpus } = deps({ search: await loaded() });
    const blocks = Array.from({ length: MAX_QUERIES + 1 }, (_, i) =>
      query("motif query words --where 'morph(entry:E1)'", `q${i}`),
    ).join("\n\n");
    const out = await run(blocks, d);
    expect(out.slice(0, MAX_QUERIES).every((r) => r.state === "done")).toBe(true);
    expect(out.at(-1)).toMatchObject({ state: "skipped" });
    expect(corpus).toHaveBeenCalledTimes(1);
  });

  test("stops without a result when aborted", async () => {
    const { d } = deps({ search: await loaded() });
    const abort = new AbortController();
    abort.abort();
    const out = await runGuideQueries(guide(query("motif query words --where 'morph(entry:E1)'")), {
      ...d,
      signal: abort.signal,
    });
    expect(out).toEqual([]);
  });
});

describe("guideQueriesReply and GuideQueryRuns", () => {
  const text = query("motif query words --where 'morph(entry:E1)'");
  const shown = (revision = 3) => ({ document: guide(text), revision, uri: "file:///a.fw.md" });
  const live =
    (version = 3) =>
    () => ({ uri: "file:///a.fw.md", version });
  const key = "file:///a.fw.md";

  test("answers for the shown revision only", async () => {
    const { d } = deps({ search: await loaded() });
    const runs = new GuideQueryRuns();
    const req = { revision: 3, uri: "file:///a.fw.md" };
    expect(
      (await guideQueriesReply(req, shown(), live(), runs, d, NEVER, key))?.queries,
    ).toHaveLength(1);
    expect(await guideQueriesReply(req, shown(), live(4), runs, d, NEVER, key)).toBeUndefined();
    expect(
      await guideQueriesReply({ ...req, revision: 2 }, shown(), live(2), runs, d, NEVER, key),
    ).toBeUndefined();
    expect(await guideQueriesReply(req, undefined, live(), runs, d, NEVER, key)).toBeUndefined();
  });

  test("the preview's scope stops its run when its panel closes, and not another caller's", async () => {
    const { d, corpus } = deps({ search: await loaded() });
    const seen: AbortSignal[] = [];
    // The corpus read never answers until its own signal stops, so the run is in flight when the scope ends.
    corpus.mockImplementation(((signal: AbortSignal) => {
      seen.push(signal);
      return new Promise((resolve) => signal.addEventListener("abort", () => resolve(undefined)));
    }) as never);
    const runs = new GuideQueryRuns();
    const panel = new AbortController();
    const req = { revision: 3, uri: "file:///a.fw.md" };
    const preview = guideQueriesReply(req, shown(), live(), runs, d, panel.signal, key);
    const problems = new AbortController();
    void runs.run(key, 3, shown().document, d, problems.signal);
    await Promise.resolve();
    panel.abort();
    // Still held by the Problems panel's caller.
    expect(seen[0]?.aborted).toBe(false);
    problems.abort();
    runs.workspaceChanged();
    expect(await preview).toBeUndefined();
  });

  test("runs nothing for a Guide with no query block", async () => {
    const { d, loadedDeps, corpus } = deps({ search: await loaded() });
    const plain = { ...shown(), document: guide("just text") };
    const r = await guideQueriesReply(
      { revision: 3, uri: plain.uri },
      plain,
      live(),
      new GuideQueryRuns(),
      d,
      NEVER,
      key,
    );
    expect(r?.queries).toEqual([]);
    expect(loadedDeps).not.toHaveBeenCalled();
    expect(corpus).not.toHaveBeenCalled();
  });

  test("the preview and the editor share one run of a revision; a newer one aborts it; invalidate reruns", async () => {
    const { d, corpus } = deps({ search: await loaded() });
    const runs = new GuideQueryRuns();
    const doc = guide(text);
    const [a, b] = await Promise.all([
      runs.run(key, 1, doc, d, NEVER),
      runs.run(key, 1, doc, d, NEVER),
    ]);
    expect(a).toBe(b);
    expect(corpus).toHaveBeenCalledTimes(1);
    runs.invalidate();
    await runs.run(key, 1, doc, d, NEVER);
    expect(corpus).toHaveBeenCalledTimes(2);
    const old = runs.run(key, 5, doc, d, NEVER);
    const newer = runs.run(key, 6, doc, d, NEVER);
    expect(await newer).toHaveLength(1);
    // The aborted run returns nothing rather than a half answer.
    expect(await old).toBeUndefined();
  });

  test("a caller's signal cancels the run; with another caller waiting, one leaving leaves the run going", async () => {
    const { d } = deps({ search: await loaded() });
    const doc = guide(text);
    const gated = () => {
      let open!: () => void;
      const gate = new Promise<void>((r) => {
        open = r;
      });
      return { open, d: { ...d, corpus: async (s: AbortSignal) => (await gate, d.corpus(s)) } };
    };
    // Alone: the abort cancels the run, nothing half-read comes back.
    const one = gated();
    const a = new AbortController();
    const alone = new GuideQueryRuns().run(key, 1, doc, one.d, a.signal);
    a.abort();
    one.open();
    expect(await alone).toBeUndefined();
    // Shared: the preview's signal aborts, the Problems panel's run (no signal of its own) finishes.
    const two = gated();
    const runs = new GuideQueryRuns();
    const preview = new AbortController();
    const first = runs.run(key, 1, doc, two.d, preview.signal);
    const second = runs.run(key, 1, doc, two.d, NEVER);
    preview.abort();
    two.open();
    expect(await second).toHaveLength(1);
    expect(await first).toHaveLength(1);
  });

  test("a search that throws becomes an error result, not a rejection", async () => {
    const { d } = deps({ search: await loaded() });
    const bad = { ...d, corpus: async () => Promise.reject(new Error("disk gone")) };
    const r = await new GuideQueryRuns().run(key, 1, guide(text), bad, NEVER);
    expect(r).toEqual([{ block: 0, state: "error", code: "search_failed", message: "disk gone" }]);
  });
});

describe("queryProblems", () => {
  test("one problem on each fence's opening line: result, or why it did not run", async () => {
    const source = `---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\n${query("motif query words --where 'morph(entry:E1)'")}\n`;
    const doc = parse(source);
    const { d } = deps({ search: await loaded() });
    const results = await runGuideQueries(doc, { ...d, signal: new AbortController().signal });
    const [p] = queryProblems(source, doc, results);
    expect(p?.range.start.line).toBe(6);
    expect(p?.message).toBe(`Query: ${queryLine(results[0] as never)}`);
    expect(p?.message).toContain("1 confirmed");
    expect(p?.severity).toBe("information");
    const bad = queryProblems(source, doc, [
      { block: 0, state: "error", code: "bad_request", message: "--where has no predicate" },
    ]);
    expect(bad[0]).toMatchObject({ severity: "warning", code: "vern.query-error" });
    expect(queryLine({ block: 0, state: "not-loaded", reason: "engine-not-loaded" })).toContain(
      "Run checks",
    );
  });

  // A Guide made in Motif has Motif corpus queries; Vern runs none of them, which is not a fault in the Guide (#249).
  const CORPUS =
    "motif query corpus forms --corpus corpus/a.json forms --group-by parse.state --sum tokens";
  const corpusGuide = (n: number, extra = "") => {
    const text = `---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\n${Array.from({ length: n }, (_, i) => query(CORPUS, `c${i}`)).join("\n\n")}${extra}\n`;
    return { text, doc: parse(text) };
  };
  const unsupported = (block: number) =>
    ({
      block,
      state: "error",
      code: "unsupported_query",
      message: "vern runs only `motif query words --where ...`; `corpus` is not supported",
    }) as const;

  test("12 Motif corpus queries are one information note, not 12 warnings", async () => {
    const { text, doc } = corpusGuide(12);
    const { d } = deps({ search: await loaded() });
    const results = await runGuideQueries(doc, { ...d, signal: new AbortController().signal });
    expect(results.every((r) => r.state === "error" && r.code === "unsupported_query")).toBe(true);
    const found = queryProblems(text, doc, results);
    expect(found.filter((p) => p.severity === "warning")).toEqual([]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      severity: "information",
      code: "vern.query-unsupported",
      // On the first block's opening line.
      range: { start: { line: 6 } },
    });
    expect(found[0]?.message).toContain("12 queries use Motif queries Vern does not run");
    expect(found[0]?.message).toContain("`corpus` is not supported");
    // #271: the note names every skipped block, on that block's opening line.
    expect(found[0]?.related).toHaveLength(12);
    expect(new Set(found[0]?.related?.map((r) => r.range.start.line)).size).toBe(12);
    expect(found[0]?.related?.[0]?.range.start.line).toBe(6);
  });

  test("one such query says so in the singular, and real errors beside it stay warnings", () => {
    const { text, doc } = corpusGuide(3);
    const found = queryProblems(text, doc, [
      unsupported(0),
      { block: 1, state: "error", code: "bad_request", message: "--where has no predicate" },
      { block: 2, state: "refused", code: "query_refused", message: "too broad" },
    ]);
    expect(found.map((p) => [p.code, p.severity])).toEqual([
      ["vern.query-unsupported", "information"],
      ["vern.query-error", "warning"],
      ["vern.query-refused", "warning"],
    ]);
    expect(found[0]?.message).toContain("1 query uses Motif queries Vern does not run");
  });

  test("queries waiting for an engine are one note that names the way to start it (#250)", () => {
    const { text, doc } = corpusGuide(3);
    const waiting = (block: number) =>
      ({ block, state: "not-loaded", reason: "engine-not-loaded", project: P }) as const;
    const found = queryProblems(text, doc, [waiting(0), waiting(1), waiting(2)]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: "information", code: "vern.query-not-started" });
    expect(found[0]?.message).toContain("3 queries not run yet");
    expect(found[0]?.message).toContain("Run checks");
    expect(found[0]?.message).not.toMatch(/never starts|hover/);
  });
});

describe("Motif predicates, ignored keys, corpus reuse, passthrough", () => {
  test("a predicate other than morph() is refused by name, before any engine", async () => {
    const { d, loadedDeps, corpus } = deps({ search: await loaded() });
    const [r] = await run(query("motif query words --where 'seq(root:kib, CAUS)'"), d);
    expect(r).toMatchObject({ state: "error", code: "unsupported_query" });
    expect(r?.state === "error" && r.message).toContain(
      "--where seq(...) is not supported in Vern",
    );
    expect(loadedDeps).not.toHaveBeenCalled();
    expect(corpus).not.toHaveBeenCalled();
  });

  test("keys vern does not honour are listed on the result, not dropped", async () => {
    const { d } = deps({ search: await loaded() });
    const block =
      "```motif-query\nid: q\ntitle: Plural\nrun: motif query words --where 'morph(entry:E1)'\ncolumns: form\nexpect: none\n```";
    const [r] = await run(block, d);
    expect(r?.ignored).toEqual(["expect", "columns"]);
    expect(
      (await run(query("motif query words --where 'morph(entry:E1)'"), d))[0]?.ignored,
    ).toBeUndefined();
  });

  test("a second run with no workspace change does not read the files again; a change does", async () => {
    const { d, corpus } = deps({ search: await loaded() });
    const runs = new GuideQueryRuns();
    const doc = guide(query("motif query words --where 'morph(entry:E1)'"));
    await runs.run("k", 1, doc, d, NEVER);
    await runs.run("k", 2, doc, d, NEVER);
    expect(corpus).toHaveBeenCalledTimes(1);
    runs.workspaceChanged();
    await runs.run("k", 3, doc, d, NEVER);
    expect(corpus).toHaveBeenCalledTimes(2);
  });

  test("maybe and undecided pass through with their reasons, and only 20 words are listed", async () => {
    const fake = await loaded();
    const words = Array.from({ length: 25 }, (_, i) => `wo${String.fromCharCode(97 + i)}`);
    const engine = {
      state: fake.engine.state,
      segment: fake.engine.segment.bind(fake.engine),
      analyze: async () => ({ ok: false as const, error: { code: "budget", message: "capped" } }),
      readings: async () => ({ ok: false as const, error: { code: "budget", message: "capped" } }),
      screen: async (_o: unknown, ws: string[]) => ({
        ok: true as const,
        value: {
          status: { state: "followed" as const, members: [] },
          rows: ws.map((wordform, index) => ({
            index,
            wordform,
            answer: index % 2 === 0 ? ("maybe" as const) : ("undecided" as const),
            ...(index % 2 === 0 ? {} : { reason: "capped" }),
          })),
        },
      }),
    };
    const { d } = deps({ search: { engine, lexicon: noLexicon } as never });
    const stubCorpus = { ...corpusOf(), files: [{ path: "a.txt", text: words.join(" ") }] };
    const [r] = await run(query("motif query words --where 'morph(entry:E1)'"), {
      ...d,
      corpus: async () => stubCorpus,
    });
    if (r?.state !== "done") throw new Error(`expected done, got ${r?.state}`);
    expect(r.counts).toMatchObject({ maybe: 13, undecided: 12, confirmed: 0 });
    expect(r.hits).toHaveLength(20);
    expect(r.hitsOmitted).toBe(5);
    expect(r.hits[0]).toMatchObject({ answer: "maybe", reason: "confirm.budget" });
    expect(r.hits.at(-1)?.answer).toBe("undecided");
  });
});

describe("workspace changes reach what is on screen", () => {
  const block = query("motif query words --where 'morph(entry:E1)'");

  test("same Guide revision, a file change, a reload: a new run on the new files", async () => {
    const { d, corpus } = deps({ search: await loaded() });
    const runs = new GuideQueryRuns();
    const doc = guide(block);
    const first = await runs.run("k", 1, doc, d, NEVER);
    expect(await runs.run("k", 1, doc, d, NEVER)).toBe(first);
    runs.workspaceChanged();
    corpus.mockImplementation(async () => ({
      ...corpusOf(),
      files: [{ path: "b.txt", text: "bamoso bamoso bamoso" }],
    }));
    const second = await runs.run("k", 1, doc, d, NEVER);
    expect(second).not.toBe(first);
    expect(second?.[0]?.state === "done" && second[0].hits[0]?.occurrences).toBe(3);
  });

  test("a run whose corpus read is cut short by a change is discarded, never answered from the partial files", async () => {
    const { d, corpus } = deps({ search: await loaded() });
    let release: (c: QueryCorpus) => void = () => {};
    corpus.mockImplementationOnce(() => new Promise<QueryCorpus>((resolve) => (release = resolve)));
    const runs = new GuideQueryRuns();
    const doc = guide(block);
    const stale = runs.run("k", 1, doc, d, NEVER);
    runs.workspaceChanged();
    release({ ...corpusOf(), files: [] }); // the partial read finishes after the change
    expect(await stale).toBeUndefined();
    const fresh = await runs.run("k", 1, doc, d, NEVER);
    expect(fresh?.[0]?.state === "done" && fresh[0].counts.confirmed).toBe(1);
  });
});

describe("--in corpus:<paths> and the Guide's own file", () => {
  const f = (path: string): SourceFile => ({ path, text: "" });
  const all = [
    f("texts/a.md"),
    f("texts/sub/b.txt"),
    f("docs/c.txt"),
    f("guide/x.fw.md"),
    f("top.txt"),
  ];
  const names = (x: SourceFile[]) => x.map((y) => y.path);

  test("no --in searches the workspace, less Guide working copies", () => {
    expect(names(searched(all, undefined))).toEqual([
      "texts/a.md",
      "texts/sub/b.txt",
      "docs/c.txt",
      "top.txt",
    ]);
  });

  test("a path names a file, a folder or a glob", () => {
    expect(names(searched(all, ["texts"]))).toEqual(["texts/a.md", "texts/sub/b.txt"]);
    expect(names(searched(all, ["top.txt", "./docs/"]))).toEqual(["docs/c.txt", "top.txt"]);
    expect(names(searched(all, ["texts/*.md"]))).toEqual(["texts/a.md"]);
    expect(names(searched(all, ["**/*.txt"]))).toEqual([
      "texts/sub/b.txt",
      "docs/c.txt",
      "top.txt",
    ]);
    expect(names(searched(all, ["guide/x.fw.md"]))).toEqual([]);
  });

  test("a block with --in searches only those files", async () => {
    const { d } = deps({ search: await loaded() });
    const two: QueryCorpus = {
      ...corpusOf(),
      files: [
        { path: "a.txt", text: "bamoso" },
        { path: "b.txt", text: "bamoso bamoso" },
      ],
    };
    const [r] = await run(query("motif query words --in corpus:b.txt --where 'morph(entry:E1)'"), {
      ...d,
      corpus: async () => two,
    });
    expect(r?.state === "done" && [r.files, r.hits[0]?.occurrences]).toEqual([1, 2]);
  });
});

describe("the preview's scope", () => {
  it("aborts when its panel closes, and when the document is edited or closed", () => {
    const panel = new AbortController();
    const doc = new AbortController();
    const scoped = (p: AbortSignal) =>
      scopeOfPreview({ scope: (extra) => AbortSignal.any([doc.signal, extra]) }, p);
    const a = scoped(panel.signal);
    expect(a.aborted).toBe(false);
    panel.abort();
    expect(a.aborted).toBe(true);
    const b = scoped(new AbortController().signal);
    doc.abort();
    expect(b.aborted).toBe(true);
    // No document yet (nothing previewed): the panel's own signal.
    const lone = new AbortController();
    expect(scopeOfPreview(undefined, lone.signal)).toBe(lone.signal);
  });
});

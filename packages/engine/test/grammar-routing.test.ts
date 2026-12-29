import { xmlExtractor } from "@vern/extract";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type CatalogProject,
  chooseGrammar,
  createRouter,
  EnginePool,
  extractFiles,
  FakeEngine,
  type PanGlossEngine,
  type QueryMember,
  routeSpans,
  type SourceFile,
  searchFilesRouted,
  vernacularMatcher,
  vernacularTagFor,
  withoutProjects,
} from "../src/index.ts";

const SWH = "/cache/swh.fwdata";
const IND = "/cache/ind.fwdata";
const SME = "/cache/sme.fwdata";
const catalog: CatalogProject[] = [
  { project: SWH, vernacular: ["swh", "swh-Latn"] },
  { project: IND, vernacular: ["id"] },
];

describe("chooseGrammar", () => {
  it("takes the first language a project's vernacular includes", () => {
    expect(chooseGrammar(["id", "swh"], catalog)).toEqual({ project: IND, language: "id" });
    expect(chooseGrammar(["en", "swh"], catalog)).toEqual({ project: SWH, language: "swh" });
  });

  it("matches case-folded and by primary subtag", () => {
    expect(chooseGrammar(["ID"], catalog)?.project).toBe(IND);
    expect(chooseGrammar(["id-ID"], catalog)?.project).toBe(IND);
    expect(chooseGrammar(["swh-KE"], catalog)?.project).toBe(SWH);
  });

  it("prefers an exact tag over a primary-subtag match", () => {
    const two: CatalogProject[] = [
      { project: "a", vernacular: ["sw"] },
      { project: "b", vernacular: ["sw-KE"] },
    ];
    expect(chooseGrammar(["sw-KE"], two)?.project).toBe("b");
  });

  it("never routes across scripts, but a tag without a script may match either", () => {
    const sr: CatalogProject[] = [
      { project: "cyr", vernacular: ["sr-Cyrl"] },
      { project: "zht", vernacular: ["zh-Hant"] },
    ];
    expect(chooseGrammar(["sr-Latn"], sr)).toBeUndefined();
    expect(chooseGrammar(["zh-Hans"], sr)).toBeUndefined();
    expect(chooseGrammar(["sr"], sr)?.project).toBe("cyr");
    expect(chooseGrammar(["sr-RS"], sr)?.project).toBe("cyr");
    expect(chooseGrammar(["sr-Cyrl-RS"], sr)?.project).toBe("cyr");
  });

  it("lets an exact match later in the set beat a primary-subtag match on an earlier language", () => {
    const two: CatalogProject[] = [
      { project: "a", vernacular: ["sr"] },
      { project: "b", vernacular: ["swh"] },
    ];
    expect(chooseGrammar(["sr-RS", "swh"], two)).toEqual({ project: "b", language: "swh" });
    expect(chooseGrammar(["sr-RS"], two)?.project).toBe("a");
  });

  it("breaks a tie with the default project, else catalog order", () => {
    const both: CatalogProject[] = [
      { project: "a", vernacular: ["sw"] },
      { project: "b", vernacular: ["sw"] },
    ];
    expect(chooseGrammar(["sw"], both)?.project).toBe("a");
    expect(chooseGrammar(["sw"], both, "b")?.project).toBe("b");
  });

  it("sends an empty set to the default project and a set nothing matches nowhere", () => {
    expect(chooseGrammar([], catalog, IND)).toEqual({ project: IND });
    expect(chooseGrammar([], catalog)).toBeUndefined();
    expect(chooseGrammar(["fr", "en"], catalog, IND)).toBeUndefined();
  });
});

function setup(maxLoaded = 2) {
  const created: string[] = [];
  const disposed: string[] = [];
  const pool = new EnginePool({
    maxLoaded,
    create: (project) => {
      created.push(project);
      const e = new FakeEngine({ analyses: {}, known: [] });
      const dispose = e.dispose.bind(e);
      e.dispose = async () => {
        disposed.push(project);
        await dispose();
      };
      return e;
    },
  });
  return { pool, created, disposed };
}

describe("createRouter by language", () => {
  it("returns the pool's engine for the chosen project and undefined for no match", () => {
    const { pool } = setup();
    const route = createRouter(pool, { catalog: () => catalog, defaultProject: () => SWH });
    expect(route({ languages: ["id", "swh"] })).toBe(pool.engine(IND));
    expect(route({ languages: ["en", "swh"] })).toBe(pool.engine(SWH));
    expect(route({ languages: ["fr"] })).toBeUndefined();
    expect(route({ project: SME })).toBe(pool.engine(SME));
  });

  it("starts nothing until an engine is used, and keeps at most 2 loaded (LRU) across three projects", async () => {
    const { pool, created, disposed } = setup(2);
    const three = [...catalog, { project: SME, vernacular: ["se"] }];
    const route = createRouter(pool, { catalog: () => three, defaultProject: () => SWH });
    const engines = [["swh"], ["id"], ["se"]].map((l) => route({ languages: l }));
    expect(created).toEqual([]);
    for (const e of engines) await e?.analyze("x");
    expect(created).toEqual([SWH, IND, SME]);
    expect(disposed).toEqual([SWH]);
    expect(pool.loaded().map((l) => l.project)).toEqual([IND, SME]);
  });
});

const query = { version: "motif.query.v2", from: "wordforms", where: { morph: "gloss" } } as const;
const file = (path: string, body: string): SourceFile => ({ path, text: `<r>${body}</r>` });
const MIXED = file(
  "mixed.xml",
  '<p xml:lang="swh">kitabu</p><p xml:lang="id">buku</p><p xml:lang="fr">livre</p><p xml:lang="swh">mtoto</p>',
);

const gloss = (entries: number, msas: number, status: QueryMember["status"] = "followed") => [
  { token: "read", kind: "class", status, entries, msas, suppliedEntries: 0 },
];

/** The pool's engine for segmenting; every word it is asked about is `undecided`, so each stays a hit. */
const pooled = (
  e: PanGlossEngine,
  asked: (words: string[]) => void,
  members: QueryMember[] = gloss(1, 1),
) => ({
  get state() {
    return e.state;
  },
  segment: e.segment.bind(e),
  analyze: async () => ({ ok: false as const, error: { code: "stub", message: "no parse here" } }),
  queryWords: async (_query: unknown, words: string[]) => {
    asked(words);
    return {
      ok: true as const,
      value: {
        rows: words.map((wordform) => ({
          wordform,
          answer: "undecided" as const,
          reason: "test",
        })),
        members,
        cancelled: false,
      },
    };
  },
});

function routed(maxLoaded = 2) {
  const { pool, created, disposed } = setup(maxLoaded);
  const asked: Record<string, string[]> = {};
  return {
    pool,
    created,
    disposed,
    asked,
    deps: (extra: Partial<Parameters<typeof searchFilesRouted>[0]> = {}) => ({
      catalog,
      defaultProject: SWH,
      sources: () => ({ default: "swh" }),
      depsFor: async (project: string) => ({
        ok: true as const,
        value: {
          engine: pooled(pool.engine(project), (words) => {
            asked[project] = words;
          }),
        },
      }),
      ...extra,
    }),
  };
}

describe("searchFilesRouted", () => {
  it("sends each span to the project of its language and tags the hits", async () => {
    const t = routed();
    const unrouted: [string, number][] = [];
    const r = await searchFilesRouted(t.deps(), query, [MIXED], {
      onUnrouted: (p, n) => unrouted.push([p, n]),
    });
    expect(t.asked[SWH]).toEqual(["kitabu", "mtoto"]);
    expect(t.asked[IND]).toEqual(["buku"]);
    expect(r.ok && r.value.hits.map((h) => [h.wordform, h.project])).toEqual([
      ["kitabu", SWH],
      ["mtoto", SWH],
      ["buku", IND],
    ]);
    // livre (fr) matches no project: skipped, reported once for the file, not an error.
    expect(unrouted).toEqual([["mixed.xml", 1]]);
    expect(r.ok && r.value.readErrors).toEqual([]);
  });

  it("carries per-project totals so removing one project keeps the remaining hits and exact totals (#651)", async () => {
    const t = routed();
    const r = await searchFilesRouted(t.deps(), query, [MIXED]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Object.keys(r.value.byProject ?? {}).sort()).toEqual([IND, SWH].sort());
    expect(r.value.byProject?.[SWH]?.wordforms).toBe(2);
    expect(r.value.byProject?.[IND]?.wordforms).toBe(1);
    expect(r.value.wordforms).toBe(3);

    const onlyInd = withoutProjects(r.value, new Set([SWH]));
    expect(onlyInd).toBeDefined();
    expect(onlyInd?.hits.map((h) => [h.wordform, h.project])).toEqual([["buku", IND]]);
    expect(onlyInd?.counts).toEqual(r.value.byProject?.[IND]?.counts);
    expect(onlyInd?.tokens).toEqual(r.value.byProject?.[IND]?.tokens);
    expect(onlyInd?.wordforms).toBe(1);
    expect(onlyInd?.coverage.words).toEqual({ searched: 1, total: 1 });
    expect(onlyInd?.coverage.files).toEqual(r.value.coverage.files);
    expect(Object.keys(onlyInd?.byProject ?? {})).toEqual([IND]);

    // Removing the last remaining project returns undefined so the caller clears cleanly.
    expect(onlyInd && withoutProjects(onlyInd, new Set([IND]))).toBeUndefined();
    // An outcome without byProject cannot be split.
    const { byProject: _bp, ...unsplit } = r.value;
    expect(withoutProjects(unsplit, new Set([SWH]))).toBeUndefined();
  });

  it("updates outcome.resolved from the remaining lane when the first project is removed (#651)", async () => {
    const t = routed();
    const r = await searchFilesRouted(
      t.deps({
        depsFor: async (project) => ({
          ok: true as const,
          value: {
            engine: pooled(
              t.pool.engine(project),
              () => {},
              project === SWH ? gloss(1, 1) : gloss(2, 3),
            ),
          },
        }),
      }),
      query,
      [MIXED],
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // SWH is the first lane in MIXED, so the full outcome initially carries SWH's resolved counts.
    expect(r.value.resolved).toEqual([{ token: "read", kind: "class", entries: 1, msas: 1 }]);
    const onlyInd = withoutProjects(r.value, new Set([SWH]));
    expect(onlyInd).toBeDefined();
    expect(onlyInd?.resolved).toEqual(r.value.byProject?.[IND]?.resolved);
    expect(onlyInd?.resolved).toEqual([{ token: "read", kind: "class", entries: 2, msas: 3 }]);
  });

  it("is no_match only when every project's grammar lacks the item", async () => {
    const t = routed();
    const depsWith = (swh: QueryMember[], ind: QueryMember[]) =>
      t.deps({
        depsFor: async (project) => ({
          ok: true as const,
          value: {
            engine: pooled(t.pool.engine(project), () => {}, project === SWH ? swh : ind),
          },
        }),
      });
    const none = gloss(0, 0, "absent");
    const one = await searchFilesRouted(depsWith(none, gloss(1, 2)), query, [MIXED]);
    expect(one.ok && one.value.resolved).toEqual([
      { token: "read", kind: "class", entries: 1, msas: 2 },
    ]);
    const all = await searchFilesRouted(depsWith(none, none), query, [MIXED]);
    expect(all).toMatchObject({ ok: false, error: { code: "no_match" } });
  });

  it("searches the other projects when one grammar refuses the query, and says which", async () => {
    const t = routed();
    const refusal = { code: "query_refused", message: "unknown entry" };
    const deps = (refusers: string[]) =>
      t.deps({
        depsFor: async (project) => ({
          ok: true as const,
          value: {
            engine: {
              ...pooled(t.pool.engine(project), () => {}),
              ...(refusers.includes(project)
                ? { queryWords: async () => ({ ok: false as const, error: refusal }) }
                : {}),
            },
          },
        }),
      });
    const r = await searchFilesRouted(deps([IND]), query, [MIXED]);
    expect(r.ok && r.value.hits.map((h) => h.project)).toEqual([SWH, SWH]);
    expect(r.ok && r.value.refused).toEqual([{ project: IND, message: "unknown entry" }]);
    expect(r.ok && r.value.coverage.words).toEqual({ searched: 2, total: 3 });
    const both = await searchFilesRouted(deps([IND, SWH]), query, [MIXED]);
    expect(both).toMatchObject({ ok: false, error: refusal });
  });

  it("falls back through the ordered set", async () => {
    const t = routed();
    // Markup lists en first, which no project has; the second language decides.
    const f = file("a.xml", '<p xml:lang="en">buku</p>');
    const sources = (x: SourceFile) => ({
      file: x.path === "a.md" ? ["en", "id"] : undefined,
      default: "swh",
    });
    const md: SourceFile = { path: "a.md", text: "buku" };
    const r = await searchFilesRouted(t.deps({ sources }), query, [md, f]);
    expect(t.asked[IND]).toEqual(["buku"]);
    expect(t.asked[SWH]).toBeUndefined();
    expect(r.ok && r.value.hits.map((h) => h.project)).toEqual([IND]);
  });

  it("uses the default project for the file default and skips a span nothing matches without loading", async () => {
    const t = routed();
    const only = file("b.xml", '<p xml:lang="fr">livre</p><p xml:lang="en">book</p>');
    const unrouted: number[] = [];
    const r = await searchFilesRouted(t.deps(), query, [only], {
      onUnrouted: (_p, n) => unrouted.push(n),
    });
    expect(r).toMatchObject({ ok: true, value: { hits: [], wordforms: 0 } });
    expect(unrouted).toEqual([2]);
    expect(t.created).toEqual([]);
    const plain: SourceFile = { path: "c.xml", text: "<r>kitabu</r>" };
    await searchFilesRouted(t.deps(), query, [plain]);
    expect(t.asked[SWH]).toEqual(["kitabu"]);
  });

  it("loads only the projects that have spans and respects the pool limit with three projects", async () => {
    const t = routed(2);
    const three = [...catalog, { project: SME, vernacular: ["se"] }];
    const f = file(
      "m.xml",
      '<p xml:lang="swh">kitabu</p><p xml:lang="id">buku</p><p xml:lang="se">girji</p>',
    );
    const r = await searchFilesRouted(t.deps({ catalog: three }), query, [f]);
    expect(r.ok && r.value.hits.map((h) => h.project)).toEqual([SWH, IND, SME]);
    expect(t.created).toEqual([SWH, IND, SME]);
    expect(t.pool.loaded()).toHaveLength(2);
    expect(t.disposed).toEqual([SWH]);
  });

  it("reports the files that have no span in a project once, not per project", async () => {
    const t = routed();
    const spans = routeSpans(await extractFiles([MIXED]), {
      sources: () => ({ default: "swh" }),
      choose: (l) => chooseGrammar(l, catalog)?.project,
    });
    expect(spans.projects).toEqual([SWH, IND]);
    expect(spans.unrouted.get("mixed.xml")).toBe(1);
    void t;
  });
});

describe("a routed search extracts each file once", () => {
  afterEach(() => vi.restoreAllMocks());
  it("parses the file one time however many projects its spans go to", async () => {
    const extract = vi.spyOn(xmlExtractor, "extract");
    const t = routed();
    const r = await searchFilesRouted(t.deps(), query, [MIXED]);
    expect(r.ok && [...new Set(r.value.hits.map((h) => h.project))]).toEqual([SWH, IND]);
    expect(extract).toHaveBeenCalledTimes(1);
  });
});

describe("a routed search delegates case policy to PanGloss (#524)", () => {
  it("sends Turkish words once, as written", async () => {
    const TR = "/cache/tr.fwdata";
    const t = routed();
    const r = await searchFilesRouted(
      t.deps({ catalog: [{ project: TR, vernacular: ["tr"] }], defaultProject: TR }),
      query,
      [file("t.xml", '<p xml:lang="tr">\u0130stanbul I\u015f\u0131k</p>')],
    );
    expect(r.ok).toBe(true);
    expect(t.asked[TR]).toEqual(["\u0130stanbul", "I\u015f\u0131k"]);
  });

  it("is a stopped, empty search when aborted before any span routes", async () => {
    const t = routed();
    const ac = new AbortController();
    ac.abort();
    const r = await searchFilesRouted(t.deps(), query, [MIXED], { signal: ac.signal });
    expect(r).toMatchObject({
      ok: true,
      value: { hits: [], coverage: { stopped: { unreadFiles: true } } },
    });
  });
});

describe("searchFilesRouted limits", () => {
  it("starts no further serve once the run is aborted", async () => {
    const t = routed();
    const ac = new AbortController();
    const started: string[] = [];
    const base = t.deps();
    const r = await searchFilesRouted(
      {
        ...base,
        depsFor: async (p) => {
          started.push(p);
          ac.abort();
          return base.depsFor(p);
        },
      },
      query,
      [MIXED],
      { signal: ac.signal },
    );
    expect(started).toEqual([SWH]);
    expect(t.created).not.toContain(IND);
    expect(r).toMatchObject({ ok: true, value: { coverage: { stopped: { unreadFiles: true } } } });
  });

  it("shares one wordform cap across projects and reports what was left out", async () => {
    const t = routed();
    const r = await searchFilesRouted(t.deps(), query, [MIXED], { limits: { maxWordforms: 2 } });
    expect(t.asked[SWH]).toEqual(["kitabu", "mtoto"]);
    // The other project's one word is past the shared cap: counted, never screened.
    expect(t.asked[IND]).toBeUndefined();
    expect(r.ok && r.value).toMatchObject({ wordforms: 2, truncated: 1 });
    expect(r.ok && r.value.hits.map((h) => h.wordform)).toEqual(["kitabu", "mtoto"]);
  });

  it("still screens the next project's words while some of the cap is left", async () => {
    const t = routed();
    const r = await searchFilesRouted(t.deps(), query, [MIXED], { limits: { maxWordforms: 3 } });
    expect(t.created).toContain(IND);
    expect(t.asked[IND]?.length).toBe(1);
    expect(r.ok && r.value.truncated).toBe(0);
  });
});

describe(".fw.md sidecar (#252)", () => {
  it("is skipped by extraction, so its path, GUID and hashes are no words", async () => {
    const sidecar = JSON.stringify({
      vern: 1,
      project: "/p/Tamil.fwdata",
      items: [{ id: "GDR-1" }],
    });
    const rs = await extractFiles([
      { path: "wc/phonology.fw.md.json", text: sidecar },
      { path: "wc/phonology.fw.md.json", text: sidecar, languageId: "json" },
    ]);
    expect(rs).toHaveLength(2);
    for (const r of rs) expect(r).toMatchObject({ skipped: true });
  });
});

describe("tags that name their language in the private part (#646)", () => {
  const two: CatalogProject[] = [
    { project: "abc", vernacular: ["qaa-x-abc"] },
    { project: "def", vernacular: ["qaa-fonipa-x-def-etic"] },
  ];
  const onlyDef = two.slice(1);

  it("routes each to its own language, whatever the script and variants", () => {
    for (const tag of ["qaa-x-abc", "QAA-X-ABC", "qaa-Latn-x-abc", "qaa-fonipa-x-abc-etic"])
      expect(chooseGrammar([tag], two, "def")?.project, tag).toBe("abc");
    expect(chooseGrammar(["qaa-x-def"], two, "abc")?.project).toBe("def");
    expect(chooseGrammar(["qaa-x-def-audio"], two)?.project).toBe("def");
  });

  it("has no project when only another language is open", () => {
    for (const tag of ["qaa-x-abc", "qaa-Latn-x-abc", "qaa", "qaa-x-audio", "x-def"])
      expect(chooseGrammar([tag], onlyDef, "def"), tag).toBeUndefined();
    expect(chooseGrammar(["x-abc"], [{ project: "p", vernacular: ["x-def"] }])).toBeUndefined();
    for (const lang of ["qtz", "mis", "mul", "und"]) {
      const one = [{ project: "p", vernacular: [`${lang}-x-abc`] }];
      expect(chooseGrammar([`${lang}-x-def`], one), lang).toBeUndefined();
      expect(chooseGrammar([`${lang}-Latn-x-abc`], one)?.project, lang).toBe("p");
    }
    expect(vernacularMatcher(["qaa-x-def"])(["qaa-x-abc"])).toBe(false);
    expect(vernacularTagFor("qaa-x-abc", ["qaa-x-def"])).toBeUndefined();
    expect(vernacularTagFor("qaa-Latn-x-abc", ["qaa-x-def", "qaa-x-abc"])).toBe("qaa-x-abc");
  });

  it("reads no script after x, so two writing systems of one language match", () => {
    const pairs = [
      ["qaa-x-abc-etic", "qaa-x-abc-emic"],
      ["qaa-Latn-x-abc", "qaa-fonipa-x-abc-etic"],
      ["qaa-Latn-x-kalm", "qaa-x-kalm"],
      ["seh-x-etic", "seh-Latn"],
    ] as const;
    for (const [a, b] of pairs)
      for (const [tag, own] of [
        [a, b],
        [b, a],
      ] as const)
        expect(vernacularTagFor(tag, [own]), `${tag} in ${own}`).toBe(own);
    for (const [a, b] of [
      ["qaa-Latn-x-abc", "qaa-Cyrl-x-abc"],
      ["seh-Latn-x-etic", "seh-Cyrl"],
    ] as const)
      expect(vernacularTagFor(a, [b]), `${a} in ${b}`).toBeUndefined();
  });

  it("still never crosses scripts", () => {
    const latn = [{ project: "p", vernacular: ["qaa-Latn-x-abc"] }];
    expect(chooseGrammar(["qaa-Cyrl-x-abc"], latn)).toBeUndefined();
  });

  it("leaves a real language matching by its first part", () => {
    const real: CatalogProject[] = [
      { project: "ta", vernacular: ["ta"] },
      { project: "sr", vernacular: ["sr-Cyrl"] },
      { project: "seh", vernacular: ["seh"] },
    ];
    expect(chooseGrammar(["ta-IN"], real)?.project).toBe("ta");
    expect(chooseGrammar(["sr-Latn"], real)).toBeUndefined();
    expect(chooseGrammar(["seh-x-dialect"], real)?.project).toBe("seh");
    expect(chooseGrammar(["seh"], [{ project: "d", vernacular: ["seh-x-dialect"] }])?.project).toBe(
      "d",
    );
  });

  it("sends a search's span to its own project and skips it when only another is open", async () => {
    const t = routed();
    const body = file(
      "p.xml",
      '<p xml:lang="qaa-x-abc">kitabu</p><p xml:lang="qaa-x-def">buku</p>',
    );
    const both = [
      { project: SWH, vernacular: ["qaa-x-abc"] },
      { project: IND, vernacular: ["qaa-x-def"] },
    ];
    await searchFilesRouted(t.deps({ catalog: both }), query, [body]);
    expect([t.asked[SWH], t.asked[IND]]).toEqual([["kitabu"], ["buku"]]);

    const one = routed();
    const unrouted: number[] = [];
    await searchFilesRouted(one.deps({ catalog: both.slice(1) }), query, [body], {
      onUnrouted: (_p, n) => unrouted.push(n),
    });
    expect([one.asked[SWH], one.asked[IND]]).toEqual([undefined, ["buku"]]);
    expect(unrouted).toEqual([1]);
  });
});

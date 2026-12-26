import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CachingEngine,
  createRouter,
  EnginePool,
  FakeEngine,
  type Lexicon,
  type LexiconSearchRow,
  resolveQuery,
  ServeEngine,
} from "../src/index.ts";
import { mapLexiconSearch } from "../src/lexicon-search.ts";
import type { ServeResult } from "../src/serve-client.ts";

const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const fixture = (name: string) =>
  fileURLToPath(new URL(`./fixtures/${name}.transcript.jsonl`, import.meta.url));

describe("mapLexiconSearch", () => {
  it("maps valid rows, counts, didYouMean, and stopReason", () => {
    const r = mapLexiconSearch({
      id: "1",
      type: "result",
      rows: [
        {
          entryGuid: "e1",
          senseGuid: "s1",
          msaGuid: "m1",
          kind: "suffix",
          form: "-ான்",
          citationForm: "ான்",
          allomorphs: ["-ான்"],
          gloss: "3SG.M",
          category: "v",
          slot: "terminal-PNG",
          features: ["num:sg", "gen:m"],
          matchedField: "gloss",
          matchedSpans: [{ start: 0, end: 3 }],
          score: 0.1,
        },
      ],
      totalMatched: 1,
      didYouMean: null,
      counts: { kind: { suffix: 1 }, category: { v: 1 }, slot: { "terminal-PNG": 1 } },
      stopReason: "work_limit",
    } as ServeResult);
    expect(r).toEqual({
      ok: true,
      value: {
        rows: [
          {
            entryGuid: "e1",
            senseGuid: "s1",
            msaGuid: "m1",
            kind: "suffix",
            form: "-ான்",
            citationForm: "ான்",
            allomorphs: ["-ான்"],
            gloss: "3SG.M",
            category: "v",
            slot: "terminal-PNG",
            features: ["num:sg", "gen:m"],
            matchedField: "gloss",
            matchedSpans: [{ start: 0, end: 3 }],
            score: 0.1,
          },
        ],
        totalMatched: 1,
        didYouMean: null,
        counts: { kind: { suffix: 1 }, category: { v: 1 }, slot: { "terminal-PNG": 1 } },
        stopReason: "work_limit",
      },
    });
  });

  it.each([
    [
      "non-list rows",
      { rows: {}, totalMatched: 0, didYouMean: null, counts: { kind: {}, category: {}, slot: {} } },
    ],
    [
      "invalid kind",
      {
        rows: [{ kind: "bad", form: "a", matchedField: "form", matchedSpans: [], score: 0 }],
        totalMatched: 1,
        didYouMean: null,
        counts: { kind: {}, category: {}, slot: {} },
      },
    ],
    [
      "negative totalMatched",
      {
        rows: [],
        totalMatched: -1,
        didYouMean: null,
        counts: { kind: {}, category: {}, slot: {} },
      },
    ],
    ["bad counts", { rows: [], totalMatched: 0, didYouMean: null, counts: { kind: {} } }],
    [
      "non-string optional row field",
      {
        rows: [
          { kind: "root", form: "a", gloss: 42, matchedField: "form", matchedSpans: [], score: 0 },
        ],
        totalMatched: 1,
        didYouMean: null,
        counts: { kind: {}, category: {}, slot: {} },
      },
    ],
    [
      "non-string stopReason",
      {
        rows: [],
        totalMatched: 0,
        didYouMean: null,
        counts: { kind: {}, category: {}, slot: {} },
        stopReason: 123,
      },
    ],
    [
      "invalid matchKind",
      {
        rows: [
          {
            kind: "root",
            form: "a",
            matchKind: "regex",
            matchedField: "form",
            matchedSpans: [],
            score: 0,
          },
        ],
        totalMatched: 1,
        didYouMean: null,
        counts: { kind: {}, category: {}, slot: {} },
      },
    ],
    [
      "negative homograph",
      {
        rows: [
          {
            kind: "root",
            form: "a",
            homograph: -1,
            matchedField: "form",
            matchedSpans: [],
            score: 0,
          },
        ],
        totalMatched: 1,
        didYouMean: null,
        counts: { kind: {}, category: {}, slot: {} },
      },
    ],
    [
      "non-string glosses value",
      {
        rows: [
          {
            kind: "root",
            form: "a",
            glosses: { en: 42 },
            matchedField: "form",
            matchedSpans: [],
            score: 0,
          },
        ],
        totalMatched: 1,
        didYouMean: null,
        counts: { kind: {}, category: {}, slot: {} },
      },
    ],
  ])("rejects malformed reply: %s", (_name, reply) => {
    const r = mapLexiconSearch({ id: "1", type: "result", ...reply } as ServeResult);
    expect(!r.ok && r.error.code).toBe("bad_reply");
  });

  it("maps v0.52.0 row fields (lexemeForm, headword, homograph, glossWs, glosses, matchKind)", () => {
    const r = mapLexiconSearch({
      id: "1",
      type: "result",
      rows: [
        {
          kind: "root",
          form: "ta-",
          lexemeForm: "ta",
          headword: "ta",
          homograph: 2,
          gloss: "TA",
          glossWs: "en",
          glosses: { en: "TA", fr: "ta" },
          matchKind: "exact",
          matchedField: "form",
          matchedSpans: [{ start: 0, end: 2 }],
          score: 0,
        },
      ],
      totalMatched: 1,
      didYouMean: null,
      counts: { kind: { root: 1 }, category: {}, slot: {} },
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.rows[0]).toMatchObject({
        lexemeForm: "ta",
        headword: "ta",
        homograph: 2,
        glossWs: "en",
        glosses: { en: "TA", fr: "ta" },
        matchKind: "exact",
      });
    }
  });
});

describe("ServeEngine.lexiconSearch (live transcript)", () => {
  it("replays recorded v0.55.0 inventory.featureAbbreviations and lexiconSearch queries", async () => {
    const e = new ServeEngine({ command: process.execPath, prefixArgs: [fake] });
    try {
      expect(await e.loadProject(fixture("lexicon-search"))).toEqual({
        ok: true,
        value: undefined,
      });
      expect(e.state.kind === "ready" && e.state.hasScriptInventory).toBe(true);

      const inv = await e.inventory();
      expect(inv.ok && inv.value.featureAbbreviations?.standard.length).toBeGreaterThan(90);

      const browse = await e.lexiconSearch("", { limit: 10 });
      expect(browse.ok && browse.value.totalMatched).toBe(5);
      expect(browse.ok && browse.value.counts.kind).toEqual({ prefix: 2, root: 3 });

      const ga = await e.lexiconSearch("ga", { limit: 10 });
      expect(ga.ok && ga.value.rows[0]?.form).toBe("ga");
      expect(ga.ok && ga.value.rows[0]).toMatchObject({
        lexemeForm: "ga",
        headword: "ga",
        glossWs: "en",
        glosses: { en: "GA" },
        matchKind: "exact",
      });

      const filtered = await e.lexiconSearch("ta", {
        kind: "prefix",
        slot: "prefixSlot",
        limit: 10,
      });
      expect(filtered.ok && filtered.value.rows.map((r) => r.gloss)).toEqual(["TA2", "TA1"]);

      const exact = await e.lexiconSearch("TA1", { matchCase: true, wholeWord: true, limit: 10 });
      expect(exact.ok && exact.value.rows[0]?.matchedField).toBe("gloss");

      const typo = await e.lexiconSearch("bax", { limit: 10 });
      expect(typo.ok && typo.value.didYouMean).toBe("ba");
    } finally {
      await e.dispose();
    }
  });

  it("forwards glossWs, entryGuids, senseGuids, and msaGuids through KNOWN_FIELDS onto the wire (PanGloss #1715)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-ls-v052-"));
    const transcript = join(dir, "ls.transcript.jsonl");
    const lines = [
      { type: "transcript", pin: "v0.55.0", schema: "pangloss.serve", schemaVersion: 4 },
      {
        type: "ready",
        schema: "pangloss.serve",
        schemaVersion: 4,
        loadMs: 1,
        diagnostics: [],
        engine: { version: "0.55.0", build: "pangloss/0.55.0+test" },
        capabilities: ["lexiconSearch"],
      },
      {
        request: {
          op: "lexiconSearch",
          query: "",
          glossWs: "fr",
          entryGuids: ["e1"],
          senseGuids: ["s1"],
          msaGuids: ["m1"],
          limit: 5,
        },
        response: {
          type: "result",
          op: "lexiconSearch",
          rows: [
            {
              entryGuid: "e1",
              senseGuid: "s1",
              msaGuid: "m1",
              kind: "root",
              form: "ga",
              lexemeForm: "ga",
              headword: "ga",
              gloss: "aller",
              glossWs: "fr",
              glosses: { en: "go", fr: "aller" },
              matchKind: "exact",
              matchedField: "form",
              matchedSpans: [],
              score: 0,
            },
          ],
          totalMatched: 1,
          didYouMean: null,
          counts: { kind: { root: 1 }, category: {}, slot: {} },
        },
      },
    ];
    writeFileSync(transcript, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
    const e = new ServeEngine({ command: process.execPath, prefixArgs: [fake] });
    try {
      expect(await e.loadProject(transcript)).toEqual({ ok: true, value: undefined });
      const res = await e.lexiconSearch("", {
        glossWs: "fr",
        entryGuids: ["e1"],
        senseGuids: ["s1"],
        msaGuids: ["m1"],
        limit: 5,
      });
      expect(res.ok && res.value.rows[0]).toMatchObject({
        gloss: "aller",
        glossWs: "fr",
        glosses: { en: "go", fr: "aller" },
      });
    } finally {
      await e.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validates empty category/slot and aborted signals before sending", async () => {
    const e = new ServeEngine({ command: process.execPath, prefixArgs: [fake] });
    expect((await e.lexiconSearch("a", { category: "" })).ok).toBe(false);
    expect((await e.lexiconSearch("a", { slot: "" })).ok).toBe(false);
    const ac = new AbortController();
    ac.abort();
    const cancelled = await e.lexiconSearch("a", { signal: ac.signal });
    expect(!cancelled.ok && cancelled.error.code).toBe("cancelled");
  });
});

describe("CachingEngine, PooledEngine, and FakeEngine lexiconSearch", () => {
  const rows: LexiconSearchRow[] = [
    {
      entryGuid: "e1",
      senseGuid: "s1",
      msaGuid: "m1",
      kind: "root",
      form: "செல்",
      gloss: "go",
      category: "v",
      matchedField: "form",
      matchedSpans: [],
      score: 0,
    },
  ];

  it("CachingEngine passes lexiconSearch through without caching across lexicon() edits", async () => {
    const inner = new FakeEngine({
      analyses: {},
      known: [],
      stems: {},
      lexiconRows: rows,
    });
    await inner.loadProject("/p");
    const cached = new CachingEngine(inner);

    const first = await cached.lexiconSearch("புது");
    expect(first.ok && first.value.totalMatched).toBe(0);

    await cached.lexicon({
      schemaVersion: 2,
      grammarName: "tam",
      sourceGrammarFingerprint: "sha256_fake",
      glossLanguage: null,
      signatures: [],
      entries: [
        {
          id: "sup_1",
          stem: "புது",
          gloss: "new",
          signatures: ["sig_a"],
          dateCreated: "2026-12-15 00:00:00.000",
          dateModified: "2026-12-15 00:00:00.000",
          authority: "supplied",
          state: "active",
        },
      ],
    });

    const second = await cached.lexiconSearch("புது");
    expect(second.ok && second.value.totalMatched).toBe(1);
    expect(second.ok && second.value.rows[0]?.entryGuid).toBe("sup_1");
    expect(inner.lexiconSearchCalls).toHaveLength(2);
  });

  it("FakeEngine excludes inactiveStems from supplied lexiconSearch results", async () => {
    const inner = new FakeEngine({
      analyses: {},
      known: [],
      stems: {},
      lexiconRows: rows,
      inactiveStems: ["sup_dead"],
    });
    await inner.loadProject("/p");
    await inner.lexicon({
      schemaVersion: 2,
      grammarName: "tam",
      sourceGrammarFingerprint: "sha256_fake",
      glossLanguage: null,
      signatures: [],
      entries: [
        {
          id: "sup_dead",
          stem: "பழைய",
          gloss: "old",
          signatures: ["sig_a"],
          dateCreated: "2026-12-15 00:00:00.000",
          dateModified: "2026-12-15 00:00:00.000",
          authority: "supplied",
          state: "active",
        },
      ],
    });
    const res = await inner.lexiconSearch("பழைய");
    expect(res.ok && res.value.totalMatched).toBe(0);
  });

  it("FakeEngine filters lexiconSearch by GUIDs before counts and projects glossWs", async () => {
    const multiRows: LexiconSearchRow[] = [
      {
        entryGuid: "e1",
        senseGuid: "s1",
        msaGuid: "m1",
        kind: "root",
        form: "செல்",
        gloss: "go",
        glosses: { en: "go", fr: "aller" },
        category: "v",
        matchedField: "form",
        matchedSpans: [],
        score: 0,
      },
      {
        entryGuid: "e2",
        senseGuid: "s2",
        msaGuid: "m2",
        kind: "prefix",
        form: "ta-",
        gloss: "TA",
        category: "n",
        slot: "prefixSlot",
        matchedField: "form",
        matchedSpans: [],
        score: 0,
      },
    ];
    const inner = new FakeEngine({ analyses: {}, known: [], lexiconRows: multiRows });
    await inner.loadProject("/p");
    const hit = await inner.lexiconSearch("", {
      entryGuids: ["E1"],
      senseGuids: ["S1"],
      msaGuids: ["M1"],
      glossWs: "fr",
    });
    expect(hit.ok).toBe(true);
    if (hit.ok) {
      expect(hit.value.totalMatched).toBe(1);
      expect(hit.value.counts).toEqual({ kind: { root: 1 }, category: { v: 1 }, slot: {} });
      expect(hit.value.rows[0]).toMatchObject({ glossWs: "fr", gloss: "aller" });
    }
    const missingWs = await inner.lexiconSearch("", { entryGuids: ["E1"], glossWs: "de" });
    expect(missingWs.ok && missingWs.value.rows[0]?.gloss).toBeUndefined();
    expect(missingWs.ok && missingWs.value.rows[0]?.glossWs).toBe("de");
    const miss = await inner.lexiconSearch("", { entryGuids: ["nope"] });
    expect(miss.ok && miss.value.totalMatched).toBe(0);
    expect(miss.ok && miss.value.counts).toEqual({ kind: {}, category: {}, slot: {} });
    expect(inner.lexiconSearchCalls[0]?.opts.glossWs).toBe("fr");
  });

  it("PooledEngine forwards lexiconSearch", async () => {
    const pool = new EnginePool({
      create: () => new FakeEngine({ analyses: {}, known: [], lexiconRows: rows }),
    });
    const route = createRouter(pool);
    const engine = route({ project: join("/tmp", "p.fwdata") });
    const res = await engine.lexiconSearch?.("go");
    expect(res?.ok && res.value.rows[0]?.form).toBe("செல்");
    await pool.dispose();
  });
});

describe("resolveQuery with entry:<entryGuid>:<msaGuid> sense restriction", () => {
  const lexicon: Lexicon = {
    msasByGloss: () => [],
    stemMsasByCategory: () => [],
    classToken: () => undefined,
    entryOfForm: () => undefined,
  };

  it("narrows an entry:entryGuid:msaGuid token into restrict while sending entry:entryGuid to screen", () => {
    const r = resolveQuery(
      {
        version: "motif.query.v2",
        from: "wordforms",
        where: { morph: "entry:ENTRY-1:MSA-2" },
      },
      lexicon,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.query).toEqual({
      version: "motif.query.v2",
      from: "wordforms",
      where: { morph: "entry:ENTRY-1" },
    });
    expect(r.value.restrict).toEqual(new Map([["entry-1", new Set(["msa-2"])]]));
  });

  it("lifts restriction when an unrestricted entry:entryGuid is also present", () => {
    const r = resolveQuery(
      {
        version: "motif.query.v2",
        from: "wordforms",
        where: { or: [{ morph: "entry:ENTRY-1:MSA-2" }, { morph: "entry:ENTRY-1" }] },
      },
      lexicon,
    );
    expect(r.ok && r.value.restrict.size).toBe(0);
  });
});

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CachingEngine,
  createRouter,
  EnginePool,
  FakeEngine,
  type LexiconEntryItem,
  ServeEngine,
  type ServeResult,
  supportsOp,
} from "../src/index.ts";
import { mapLexiconEntry } from "../src/lexicon-entry.ts";

const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const fixture = (name: string) =>
  fileURLToPath(new URL(`./fixtures/${name}.transcript.jsonl`, import.meta.url));

describe("mapLexiconEntry", () => {
  it("maps optional markers, definition, homograph, citationForm, and derivational MSA fields", () => {
    const r = mapLexiconEntry({
      id: "1",
      type: "result",
      entries: [
        {
          id: "e1",
          lexemeForm: { en: "run" },
          citationForm: { en: "to run" },
          headword: { en: "run1" },
          homograph: 1,
          morphType: { en: "prefix" },
          allomorphs: [
            {
              id: "a1",
              form: { en: "run" },
              morphType: { en: "prefix" },
              markers: { prefix: "-", postfix: null },
            },
          ],
          msas: [
            {
              id: "m1",
              kind: "derivational",
              partOfSpeech: null,
              fromPartOfSpeech: "pos-v",
              toPartOfSpeech: "pos-n",
            },
          ],
          senses: [
            {
              id: "s1",
              msaId: "m1",
              gloss: { en: "run", fr: "courir" },
              definition: { en: "move swiftly" },
              posAbbr: { en: "v" },
              posName: { en: "verb" },
            },
          ],
        },
      ],
      missingIds: ["e-missing"],
    });
    expect(r).toEqual({
      ok: true,
      value: {
        entries: [
          {
            id: "e1",
            lexemeForm: { en: "run" },
            citationForm: { en: "to run" },
            headword: { en: "run1" },
            homograph: 1,
            morphType: { en: "prefix" },
            allomorphs: [
              {
                id: "a1",
                form: { en: "run" },
                morphType: { en: "prefix" },
                markers: { prefix: "-" },
              },
            ],
            msas: [
              {
                id: "m1",
                kind: "derivational",
                fromPartOfSpeech: "pos-v",
                toPartOfSpeech: "pos-n",
              },
            ],
            senses: [
              {
                id: "s1",
                msaId: "m1",
                gloss: { en: "run", fr: "courir" },
                definition: { en: "move swiftly" },
                posAbbr: { en: "v" },
                posName: { en: "verb" },
              },
            ],
          },
        ],
        missingIds: ["e-missing"],
      },
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ["non-list entries", { entries: {} }],
    ["invalid entry", { entries: [{ id: "e1" }] }],
    [
      "negative homograph",
      {
        entries: [
          {
            id: "e1",
            lexemeForm: { en: "a" },
            headword: { en: "a" },
            homograph: -1,
            morphType: { en: "stem" },
            allomorphs: [],
            msas: [],
            senses: [],
          },
        ],
      },
    ],
    [
      "invalid msa kind",
      {
        entries: [
          {
            id: "e1",
            lexemeForm: { en: "a" },
            headword: { en: "a" },
            morphType: { en: "stem" },
            allomorphs: [],
            msas: [{ id: "m1", kind: "unknown" }],
            senses: [],
          },
        ],
      },
    ],
    ["non-string missingIds", { entries: [], missingIds: [123] }],
  ])("rejects malformed reply: %s", (_name, reply) => {
    const r = mapLexiconEntry({ id: "1", type: "result", ...reply } as ServeResult);
    expect(!r.ok && r.error.code).toBe("bad_reply");
  });
});

describe("ServeEngine.lexiconEntry (live transcript)", () => {
  it("replays recorded v0.54.0 lexiconEntry exchanges by entryIds, senseIds+glossWs, and msaIds", async () => {
    const e = new ServeEngine({ command: process.execPath, prefixArgs: [fake] });
    try {
      expect(await e.loadProject(fixture("lexicon-entry"))).toEqual({
        ok: true,
        value: undefined,
      });
      expect(supportsOp(e, "lexiconEntry")).toBe(true);

      const byEntry = await e.lexiconEntry({
        entryIds: ["949b5f1e-7bdb-4516-8559-fd35f7360972", "00000000-0000-0000-0000-000000000000"],
      });
      expect(byEntry.ok).toBe(true);
      if (byEntry.ok) {
        expect(byEntry.value.entries.map((x) => x.headword.en)).toEqual(["ga"]);
        expect(byEntry.value.missingIds).toEqual(["00000000-0000-0000-0000-000000000000"]);
      }

      const bySense = await e.lexiconEntry({
        senseIds: ["7dbfe6df-0c44-48a2-9dac-e1885bd452b2"],
        glossWs: "en",
      });
      expect(bySense.ok).toBe(true);
      if (bySense.ok) {
        expect(bySense.value.entries[0]?.allomorphs[0]?.markers).toEqual({ postfix: "-" });
        expect(bySense.value.entries[0]?.senses.map((s) => s.gloss.en)).toEqual(["TA1", "TA2"]);
        expect(bySense.value.missingIds).toBeUndefined();
      }

      const byMsa = await e.lexiconEntry({
        msaIds: ["4d1bee74-5cf6-4d24-b1d8-a1ca68b3b0a1"],
      });
      expect(byMsa.ok && byMsa.value.entries[0]?.lexemeForm.en).toBe("ba");
    } finally {
      await e.dispose();
    }
  });

  it("handles aborted signal and unsupported_op", async () => {
    const e = new ServeEngine({ command: process.execPath, prefixArgs: [fake] });
    try {
      const ac = new AbortController();
      ac.abort();
      const cancelled = await e.lexiconEntry({ entryIds: ["e1"], signal: ac.signal });
      expect(!cancelled.ok && cancelled.error.code).toBe("cancelled");

      expect(await e.loadProject(fixture("basic"))).toEqual({ ok: true, value: undefined });
      expect(supportsOp(e, "lexiconEntry")).toBe(false);
      const unsupported = await e.lexiconEntry({ entryIds: ["e1"] });
      expect(!unsupported.ok && unsupported.error.code).toBe("unsupported_op");
    } finally {
      await e.dispose();
    }
  });
});

describe("CachingEngine, PooledEngine, and FakeEngine lexiconEntry", () => {
  const entries: LexiconEntryItem[] = [
    {
      id: "E1",
      lexemeForm: { en: "go" },
      headword: { en: "go" },
      morphType: { en: "stem" },
      allomorphs: [{ id: "A1", form: { en: "go" }, morphType: { en: "stem" } }],
      msas: [{ id: "M1", kind: "stem", partOfSpeech: "pos-v" }],
      senses: [
        {
          id: "S1",
          msaId: "M1",
          gloss: { en: "go", fr: "aller" },
          definition: { en: "to move", fr: "bouger" },
        },
      ],
    },
  ];

  it("CachingEngine passes lexiconEntry through without caching", async () => {
    const inner = new FakeEngine({ analyses: {}, known: [], lexiconEntries: entries });
    await inner.loadProject("/p");
    const cached = new CachingEngine(inner);
    const first = await cached.lexiconEntry({ entryIds: ["e1", "DEAD-BEEF"], glossWs: "en" });
    const second = await cached.lexiconEntry({ senseIds: ["s1"] });
    expect(first.ok && first.value.entries[0]?.senses[0]?.gloss).toEqual({ en: "go" });
    expect(first.ok && first.value.missingIds).toEqual(["DEAD-BEEF"]);
    expect(second.ok && second.value.entries[0]?.senses[0]?.gloss).toEqual({
      en: "go",
      fr: "aller",
    });
    expect(inner.lexiconEntryCalls).toHaveLength(2);
  });

  it("PooledEngine forwards lexiconEntry", async () => {
    const pool = new EnginePool({
      create: () => new FakeEngine({ analyses: {}, known: [], lexiconEntries: entries }),
    });
    const route = createRouter(pool);
    const engine = route({ project: join("/tmp", "p.fwdata") });
    const res = await engine.lexiconEntry?.({ msaIds: ["m1"] });
    expect(res?.ok && res.value.entries[0]?.id).toBe("E1");
    await pool.dispose();
  });
});

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mapGenerate } from "../src/generate.ts";
import {
  CachingEngine,
  createRouter,
  EnginePool,
  FakeEngine,
  type GenerateOutcome,
  ServeEngine,
  utf8OffsetsToUtf16,
} from "../src/index.ts";
import type { ServeResult } from "../src/serve-client.ts";

const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const fixture = (name: string) =>
  fileURLToPath(new URL(`./fixtures/${name}.transcript.jsonl`, import.meta.url));

describe("mapGenerate", () => {
  it("maps valid traced and untraced replies", () => {
    const r = mapGenerate({
      id: "1",
      type: "result",
      complete: true,
      stopReason: null,
      workUnits: 120,
      seedChoices: 1,
      traceSteps: 4,
      limits: { generationCap: 50_000_000, maxSeeds: 10_000, maxTraceSteps: 50_000 },
      seeds: [
        {
          seedKey: "r0/p0",
          traceTruncated: false,
          allomorphs: [
            {
              role: "root",
              entryGuid: "e1",
              msaGuid: "m1",
              allomorphId: 1,
              formGuid: "f1",
              shape: "சென்",
              ruleName: null,
            },
          ],
          surfaces: [
            {
              surface: "சென்றான்",
              derivations: 1,
              attested: true,
              normalized: null,
              stepsUnresolved: false,
              alternatives: [],
              steps: [
                {
                  stratum: "Morphology",
                  rule: { kind: "morph", id: "r1", name: null, guid: "r1" },
                  input: "சென்",
                  output: "சென்+ற",
                  subrule: 0,
                },
              ],
              morphSpans: [
                {
                  derivations: 1,
                  segmentCount: 8,
                  morphemes: [
                    {
                      item: 0,
                      spans: [{ segments: [0, 4], offsets: [0, 12] }],
                      reason: null,
                      rule: null,
                    },
                  ],
                  unattributed: [],
                },
              ],
            },
          ],
        },
      ],
    } as ServeResult);

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.seeds[0]?.surfaces[0]?.surface).toBe("சென்றான்");
    expect(r.value.seeds[0]?.surfaces[0]?.attested).toBe(true);
    expect(
      r.value.seeds[0]?.surfaces[0]?.morphSpans?.[0]?.morphemes[0]?.spans?.[0]?.offsets,
    ).toEqual([0, 12]);
  });

  it.each([
    [
      "missing complete",
      {
        workUnits: 0,
        seedChoices: 0,
        traceSteps: 0,
        limits: { generationCap: 1, maxSeeds: 1, maxTraceSteps: 1 },
        seeds: [],
      },
    ],
    [
      "bad limits",
      {
        complete: true,
        stopReason: null,
        workUnits: 0,
        seedChoices: 0,
        traceSteps: 0,
        limits: {},
        seeds: [],
      },
    ],
    [
      "bad role",
      {
        complete: true,
        stopReason: null,
        workUnits: 0,
        seedChoices: 0,
        traceSteps: 0,
        limits: { generationCap: 1, maxSeeds: 1, maxTraceSteps: 1 },
        seeds: [
          { seedKey: "r0", traceTruncated: false, allomorphs: [{ role: "other" }], surfaces: [] },
        ],
      },
    ],
  ])("rejects malformed reply: %s", (_name, reply) => {
    const r = mapGenerate({ id: "1", type: "result", ...reply } as ServeResult);
    expect(!r.ok && r.error.code).toBe("bad_reply");
  });
});

describe("utf8OffsetsToUtf16 (NFD byte offsets)", () => {
  it("slices Tamil NFD strings without re-normalizing to NFC", () => {
    const nfd = "சென்றான்".normalize("NFD");
    const spans = utf8OffsetsToUtf16(nfd, [
      { start: 0, end: 12 },
      { start: 12, end: 15 },
      { start: 15, end: 24 },
    ]);
    expect(spans.map((s) => nfd.slice(s.start, s.end))).toEqual(["சென்", "ற", "ான்"]);
  });

  it("handles decomposed Latin NFD combining marks accurately", () => {
    const nfd = "e\u0301clair"; // e + combining acute (1 + 2 = 3 bytes) + clair
    const spans = utf8OffsetsToUtf16(nfd, [
      { start: 0, end: 3 },
      { start: 3, end: 8 },
    ]);
    expect(spans.map((s) => nfd.slice(s.start, s.end))).toEqual(["e\u0301", "clair"]);
  });
});

describe("ServeEngine.generate (live transcript)", () => {
  it("replays recorded v0.53.0 generate responses (success, prohibited empty, untraced)", async () => {
    const e = new ServeEngine({ command: process.execPath, prefixArgs: [fake] });
    try {
      expect(await e.loadProject(fixture("generate"))).toEqual({ ok: true, value: undefined });

      const taga = await e.generate({
        root: {
          entryGuid: "949b5f1e-7bdb-4516-8559-fd35f7360972",
          msaGuid: "b70eb306-95ce-4180-bb15-f3edb890c1ff",
          msaClass: "MoStemMsa",
        },
        morphemes: [
          {
            entryGuid: "2d3a20d9-ee9f-4ddc-98fa-8c77c021567b",
            msaGuid: "00bf0487-2e7c-4b3d-9bec-ba254b70d24b",
            msaClass: "MoInflAffMsa",
          },
        ],
        trace: true,
        attestedWords: ["taga"],
      });
      expect(taga.ok).toBe(true);
      if (taga.ok) {
        const s = taga.value.seeds[0]?.surfaces[0];
        expect(s?.surface).toBe("taga");
        expect(s?.attested).toBe(true);
        expect(s?.steps).toHaveLength(1);
        expect(s?.morphSpans?.[0]?.morphemes.map((m) => m.spans?.[0]?.offsets)).toEqual([
          [2, 4],
          [0, 2],
        ]);
      }

      const empty = await e.generate({
        root: {
          entryGuid: "d1a369ef-af05-4e64-b67a-2f7105fca139",
          msaGuid: "4d1bee74-5cf6-4d24-b1d8-a1ca68b3b0a1",
          msaClass: "MoStemMsa",
        },
        morphemes: [
          {
            entryGuid: "2d3a20d9-ee9f-4ddc-98fa-8c77c021567b",
            msaGuid: "e923d8f9-4236-40fd-8332-a5876aa9510c",
            msaClass: "MoInflAffMsa",
          },
        ],
        trace: true,
      });
      expect(empty.ok && empty.value.seeds[0]?.surfaces).toEqual([]);

      const bare = await e.generate({
        root: {
          entryGuid: "949b5f1e-7bdb-4516-8559-fd35f7360972",
          msaGuid: "b70eb306-95ce-4180-bb15-f3edb890c1ff",
          msaClass: "MoStemMsa",
        },
        morphemes: [],
        trace: false,
      });
      expect(bare.ok && bare.value.seeds[0]?.surfaces[0]?.surface).toBe("ga");
    } finally {
      await e.dispose();
    }
  });

  it("validates mutually exclusive attestedWords/attestedWordsFile and aborted signal", async () => {
    const e = new ServeEngine({ command: process.execPath, prefixArgs: [fake] });
    const both = await e.generate({
      root: { entryGuid: "e", msaGuid: "m", msaClass: "MoStemMsa" },
      morphemes: [],
      attestedWords: ["a"],
      attestedWordsFile: "/tmp/a.txt",
    });
    expect(!both.ok && both.error.code).toBe("bad_request");

    const ac = new AbortController();
    ac.abort();
    const cancelled = await e.generate({
      root: { entryGuid: "e", msaGuid: "m", msaClass: "MoStemMsa" },
      morphemes: [],
      signal: ac.signal,
    });
    expect(!cancelled.ok && cancelled.error.code).toBe("cancelled");
  });

  it("omits msaClass on the wire when undefined and preserves formGuid (PanGloss #1748)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-gen-no-msa-"));
    const transcript = join(dir, "gen.transcript.jsonl");
    const lines = [
      { type: "transcript", pin: "v0.53.0", schema: "pangloss.serve", schemaVersion: 4 },
      {
        type: "ready",
        schema: "pangloss.serve",
        schemaVersion: 4,
        loadMs: 1,
        diagnostics: [],
        engine: { version: "0.53.0", build: "pangloss/0.53.0+test" },
        capabilities: ["generate"],
      },
      {
        request: {
          op: "generate",
          request: {
            schemaVersion: 1,
            root: { entryGuid: "e1", msaGuid: "m1" },
            morphemes: [{ entryGuid: "e2", msaGuid: "m2", formGuid: "f2" }],
          },
        },
        response: {
          type: "result",
          op: "generate",
          complete: true,
          stopReason: null,
          workUnits: 1,
          seedChoices: 1,
          traceSteps: 0,
          limits: { generationCap: 50_000_000, maxSeeds: 10_000, maxTraceSteps: 50_000 },
          seeds: [
            {
              seedKey: "r0/p0",
              allomorphs: [],
              surfaces: [{ surface: "taga", derivations: 1 }],
              traceTruncated: false,
            },
          ],
        },
      },
    ];
    writeFileSync(transcript, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
    const e = new ServeEngine({ command: process.execPath, prefixArgs: [fake] });
    try {
      expect(await e.loadProject(transcript)).toEqual({ ok: true, value: undefined });
      const res = await e.generate({
        root: { entryGuid: "e1", msaGuid: "m1", msaClass: undefined },
        morphemes: [{ entryGuid: "e2", msaGuid: "m2", msaClass: undefined, formGuid: "f2" }],
      });
      expect(res.ok && res.value.seeds[0]?.surfaces[0]?.surface).toBe("taga");
    } finally {
      await e.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("CachingEngine, PooledEngine, and FakeEngine generate", () => {
  const sample: GenerateOutcome = {
    complete: true,
    stopReason: null,
    workUnits: 10,
    seedChoices: 1,
    traceSteps: 1,
    limits: { generationCap: 50_000_000, maxSeeds: 10_000, maxTraceSteps: 50_000 },
    seeds: [
      {
        seedKey: "r0/p0",
        allomorphs: [],
        surfaces: [{ surface: "சென்றான்", derivations: 1, attested: true }],
        traceTruncated: false,
      },
    ],
  };

  it("CachingEngine passes generate through uncached", async () => {
    const inner = new FakeEngine({ analyses: {}, known: [], generate: sample });
    await inner.loadProject("/p");
    const ce = new CachingEngine(inner);
    const req = {
      root: { entryGuid: "e1", msaGuid: "m1", msaClass: "MoStemMsa" as const },
      morphemes: [],
    };
    await ce.generate(req);
    await ce.generate(req);
    expect(inner.generateCalls).toHaveLength(2);
  });

  it("PooledEngine forwards generate", async () => {
    const pool = new EnginePool({
      create: () => new FakeEngine({ analyses: {}, known: [], generate: sample }),
    });
    const route = createRouter(pool);
    const engine = route({ project: join("/tmp", "p.fwdata") });
    const res = await engine.generate?.({
      root: { entryGuid: "e1", msaGuid: "m1", msaClass: "MoStemMsa" },
      morphemes: [],
    });
    expect(res?.ok && res.value.seeds[0]?.surfaces[0]?.surface).toBe("சென்றான்");
    await pool.dispose();
  });

  it("allows omitting msaClass on root and morphemes (PanGloss #1748)", async () => {
    const inner = new FakeEngine({ analyses: {}, known: [], generate: sample });
    await inner.loadProject("/p");
    const res = await inner.generate({
      root: { entryGuid: "e1", msaGuid: "m1" },
      morphemes: [{ entryGuid: "e2", msaGuid: "m2" }],
    });
    expect(res.ok).toBe(true);
    const call = inner.generateCalls[0];
    expect(call?.root).toEqual({ entryGuid: "e1", msaGuid: "m1" });
    expect(call?.morphemes[0]).toEqual({ entryGuid: "e2", msaGuid: "m2" });
  });
});

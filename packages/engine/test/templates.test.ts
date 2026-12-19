import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  CachingEngine,
  createRouter,
  EnginePool,
  FakeEngine,
  ServeEngine,
  type TemplatesOutcome,
} from "../src/index.ts";
import type { ServeResult } from "../src/serve-client.ts";
import { mapTemplates } from "../src/templates.ts";

const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const fixture = (name: string) =>
  fileURLToPath(new URL(`./fixtures/${name}.transcript.jsonl`, import.meta.url));

describe("mapTemplates", () => {
  it("maps valid templates with pos, slots, affixes, and canonical features", () => {
    const r = mapTemplates({
      id: "1",
      type: "result",
      pos: { guid: "pos-1", abbreviation: "v", name: "Verb" },
      templates: [
        {
          guid: "t-1",
          name: "T-V",
          final: true,
          slots: [
            {
              guid: "s-1",
              name: "medial-tense",
              optional: false,
              zone: "suffix",
              affixes: [
                {
                  ruleId: "r-1",
                  entryGuid: "e-1",
                  senseGuid: "se-1",
                  msaGuid: "m-1",
                  forms: ["-ற", "-த"],
                  gloss: "PST",
                  features: [
                    {
                      feature: { id: "f1", label: "tense" },
                      value: { symbolic: [{ id: "v1", label: "PST" }] },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    } as ServeResult);

    expect(r).toEqual({
      ok: true,
      value: {
        pos: { guid: "pos-1", abbreviation: "v", name: "Verb" },
        templates: [
          {
            guid: "t-1",
            name: "T-V",
            final: true,
            slots: [
              {
                guid: "s-1",
                name: "medial-tense",
                optional: false,
                zone: "suffix",
                affixes: [
                  {
                    ruleId: "r-1",
                    entryGuid: "e-1",
                    senseGuid: "se-1",
                    msaGuid: "m-1",
                    forms: ["-ற", "-த"],
                    gloss: "PST",
                    features: [
                      {
                        feature: { id: "f1", label: "tense" },
                        value: { symbolic: [{ id: "v1", label: "PST" }] },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    });
  });

  it.each([
    ["missing templates list", { templates: "nope" }],
    ["bad pos", { pos: { name: "Verb" }, templates: [] }],
    [
      "bad slot zone",
      {
        templates: [
          {
            name: "T",
            final: true,
            slots: [{ name: "S", optional: true, zone: "infix", affixes: [] }],
          },
        ],
      },
    ],
    [
      "missing ruleId",
      {
        templates: [
          {
            name: "T",
            final: true,
            slots: [
              { name: "S", optional: true, zone: "suffix", affixes: [{ forms: [], features: [] }] },
            ],
          },
        ],
      },
    ],
  ])("rejects malformed reply: %s", (_name, reply) => {
    const r = mapTemplates({ id: "1", type: "result", ...reply } as ServeResult);
    expect(!r.ok && r.error.code).toBe("bad_reply");
  });
});

describe("ServeEngine.templates (live transcript)", () => {
  it("replays recorded v0.47.0 templates requests and pos_unknown error", async () => {
    const e = new ServeEngine({ command: process.execPath, prefixArgs: [fake] });
    try {
      expect(await e.loadProject(fixture("templates"))).toEqual({ ok: true, value: undefined });

      const all = await e.templates();
      expect(all.ok).toBe(true);
      if (all.ok) {
        expect(all.value.pos).toBeUndefined();
        expect(all.value.templates[0]?.name).toBe("verbTemplate");
        expect(all.value.templates[0]?.slots[0]?.zone).toBe("prefix");
        expect(all.value.templates[0]?.slots[0]?.affixes.map((a) => a.gloss)).toEqual([
          "TA2",
          "TA1",
        ]);
      }

      const vOnly = await e.templates("v");
      expect(vOnly.ok).toBe(true);
      if (vOnly.ok) {
        expect(vOnly.value.pos?.abbreviation).toBe("v");
        expect(vOnly.value.templates).toHaveLength(1);
      }

      const unknown = await e.templates("unknownPos");
      expect(unknown.ok).toBe(false);
      if (!unknown.ok) expect(unknown.error.code).toBe("bad_request");
    } finally {
      await e.dispose();
    }
  });

  it("rejects empty pos and aborted signals before sending", async () => {
    const e = new ServeEngine({ command: process.execPath, prefixArgs: [fake] });
    expect((await e.templates("")).ok).toBe(false);
    const ac = new AbortController();
    ac.abort();
    const cancelled = await e.templates("v", { signal: ac.signal });
    expect(!cancelled.ok && cancelled.error.code).toBe("cancelled");
  });
});

describe("CachingEngine, PooledEngine, and FakeEngine templates", () => {
  const sample: TemplatesOutcome = {
    pos: { abbreviation: "v", name: "Verb" },
    templates: [
      {
        name: "T-V",
        final: true,
        slots: [{ name: "medial-tense", optional: false, zone: "suffix", affixes: [] }],
      },
    ],
  };

  it("caches templates per (identity, pos) and clears on grammar reload or clear()", async () => {
    const inner = new FakeEngine({
      analyses: {},
      known: [],
      templates: { "": sample, v: sample },
    });
    await inner.loadProject("/p1");
    // FakeEngine state has no grammar.cacheable unless set; verify CachingEngine caches when cacheable or passes through cleanly
    const cached = new CachingEngine(inner);
    const r1 = await cached.templates("v");
    expect(r1.ok && r1.value.templates[0]?.name).toBe("T-V");

    // Verify FakeEngine returns bad_request for unknown non-empty pos instead of falling back to ""
    const missing = await inner.templates("noun");
    expect(!missing.ok && missing.error.code).toBe("bad_request");

    // Also test with cacheable grammar identity via ServeEngine + FakePangloss
    const serve = new ServeEngine({ command: process.execPath, prefixArgs: [fake] });
    try {
      await serve.loadProject(fixture("templates"));
      const ce = new CachingEngine(serve);
      const a = await ce.templates("v");
      const b = await ce.templates("v");
      expect(a.ok && b.ok).toBe(true);
      if (a.ok && b.ok) expect(b.value).toEqual(a.value);

      // Mutation of returned copy must not pollute cache
      if (a.ok) a.value.templates.pop();
      const c = await ce.templates("v");
      expect(c.ok && c.value.templates).toHaveLength(1);

      // Verify ce.clear() drops the memoized templates entry so the next call hits the inner engine again
      const spy = vi.spyOn(serve, "templates").mockResolvedValue({
        ok: true,
        value: structuredClone(sample),
      });
      expect(await ce.templates("v")).toEqual(b);
      expect(spy).toHaveBeenCalledTimes(0);

      ce.clear();
      const d = await ce.templates("v");
      expect(d).toEqual({ ok: true, value: sample });
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      await serve.dispose();
    }
  });

  it("PooledEngine forwards templates", async () => {
    const pool = new EnginePool({
      create: () => new FakeEngine({ analyses: {}, known: [], templates: sample }),
    });
    const route = createRouter(pool);
    const engine = route({ project: join("/tmp", "p.fwdata") });
    const res = await engine.templates?.("v");
    expect(res?.ok && res.value.templates[0]?.name).toBe("T-V");
    await pool.dispose();
  });
});

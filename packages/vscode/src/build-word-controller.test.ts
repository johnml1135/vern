import {
  FakeEngine,
  type GenerateOutcome,
  type GenerateRequest,
  type TemplatesOutcome,
  type WorkspaceWords,
} from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import { describe, expect, it, vi } from "vitest";
import {
  BuildWordController,
  collectWarmAttestedWords,
  resolveMsaClass,
} from "./build-word-controller.ts";

const templates: TemplatesOutcome = {
  pos: { abbreviation: "v", name: "Verb" },
  templates: [
    {
      name: "T-V",
      final: true,
      slots: [{ name: "medial-tense", optional: false, zone: "suffix", affixes: [] }],
    },
  ],
};

const outcome: GenerateOutcome = {
  complete: true,
  stopReason: null,
  workUnits: 100,
  seedChoices: 1,
  traceSteps: 2,
  limits: { generationCap: 50_000_000, maxSeeds: 10_000, maxTraceSteps: 50_000 },
  seeds: [
    {
      seedKey: "r0/p0",
      traceTruncated: false,
      allomorphs: [],
      surfaces: [{ surface: "சென்றான்", derivations: 1, attested: true }],
    },
  ],
};

describe("resolveMsaClass", () => {
  it("maps ProjectIndex MSA kinds and falls back cleanly when ProjectIndex is absent", () => {
    const fakeIndex = {
      msa: (id: string) => {
        if (id === "m-stem") return { id, kind: "stem" as const };
        if (id === "m-infl") return { id, kind: "inflectional" as const };
        if (id === "m-deriv") return { id, kind: "derivational" as const };
        if (id === "m-unclass") return { id, kind: "affix" as const };
        return undefined;
      },
    } as unknown as ProjectIndex;

    expect(resolveMsaClass(fakeIndex, "m-stem", "MoStemMsa")).toBe("MoStemMsa");
    expect(resolveMsaClass(fakeIndex, "m-infl", "MoInflAffMsa")).toBe("MoInflAffMsa");
    expect(resolveMsaClass(fakeIndex, "m-deriv", "MoInflAffMsa")).toBe("MoDerivAffMsa");
    expect(resolveMsaClass(fakeIndex, "m-unclass", "MoInflAffMsa")).toBe("MoUnclassifiedAffixMsa");
    expect(resolveMsaClass(undefined, "missing", "MoInflAffMsa")).toBe("MoInflAffMsa");
  });
});

describe("collectWarmAttestedWords", () => {
  it("returns undefined on cold scan and collects frequency-ordered words when warm", () => {
    expect(collectWarmAttestedWords(undefined, "/p")).toBeUndefined();
    const scan = {
      groups: [
        {
          project: "/p",
          wordforms: new Map([
            ["செல்வான்", { count: 2, perFile: new Map(), occurrences: [] }],
            ["சென்றான்", { count: 10, perFile: new Map(), occurrences: [] }],
          ]),
        },
      ],
      truncated: 0,
      files: 1,
      readErrors: [],
      omitted: { files: 0, oversize: 0, overTotal: 0 },
    } as unknown as WorkspaceWords;
    expect(collectWarmAttestedWords(scan, "/p")).toEqual(["சென்றான்", "செல்வான்"]);
  });
});

describe("BuildWordController", () => {
  it("loads templates + inventory on setRoot, reverses affixes for generate, maps itemToChip, and resets on reload", async () => {
    const requests: GenerateRequest[] = [];
    const engine = new FakeEngine({
      analyses: {},
      known: [],
      featureAbbreviations: {
        standard: [{ abbreviation: "PST", fullForm: "past" }],
        grammar: [],
        undefined: [],
      },
      templates: { v: templates },
      generate: (req) => {
        requests.push(req);
        return outcome;
      },
    });
    await engine.loadProject("/p");

    const changed = vi.fn();
    let showFull = false;
    const ctrl = new BuildWordController({
      hasProject: () => true,
      projectKey: () => "/cache/p",
      ws: () => [],
      engine: async () => ({ ok: true, value: engine }),
      index: () => undefined,
      warmAttestedWords: () => ["சென்றான்"],
      showFullFeatureNames: () => showFull,
      changed,
    });

    await ctrl.setRoot({
      key: "r1",
      entryGuid: "e-go",
      msaGuid: "m-go",
      form: "செல்",
      category: "v",
    });

    expect(ctrl.state().templates).toEqual(templates);
    expect(ctrl.state().featureAbbreviations?.standard).toHaveLength(1);
    expect(requests.at(-1)?.morphemes).toEqual([]);

    await ctrl.setAffixes([
      { key: "a1", entryGuid: "e-pst", msaGuid: "m-pst", form: "-ற", gloss: "PST" },
      { key: "a2", entryGuid: "e-3sg", msaGuid: "m-3sg", form: "-ான்", gloss: "3SG.M" },
    ]);

    // Affixes sent reversed to PanGloss LIFO trail; itemToChip maps them back to [root, a2, a1] -> [-1, 1, 0]
    expect(requests.at(-1)?.morphemes.map((m) => m.msaGuid)).toEqual(["m-3sg", "m-pst"]);
    expect(requests.at(-1)?.attestedWords).toEqual(["சென்றான்"]);
    expect(ctrl.state().itemToChip).toEqual([-1, 1, 0]);
    expect(ctrl.state().outcome?.seeds[0]?.surfaces[0]?.surface).toBe("சென்றான்");

    showFull = true;
    ctrl.refreshSettings();
    expect(ctrl.state().showFullFeatureNames).toBe(true);

    ctrl.reset();
    expect(ctrl.state().root).toBeUndefined();
    expect(ctrl.state().templates).toBeUndefined();
    expect(ctrl.state().featureAbbreviations).toBeUndefined();
    expect(ctrl.state().resetKey).toBe(1);
  });

  it("ignores stale concurrent setRoot/setAffixes results and recovers from unexpected rejections", async () => {
    let resolveSlow!: (v: GenerateOutcome) => void;
    let call = 0;
    const engine = new FakeEngine({
      analyses: {},
      known: [],
      templates: { "": templates, v: templates },
      generate: () => outcome,
    });
    await engine.loadProject("/p");

    // Override generate with a slow first response and a fast second response
    const origGen = engine.generate.bind(engine);
    engine.generate = (async (req, opts) => {
      call++;
      if (call === 1) {
        const val = await new Promise<GenerateOutcome>((r) => {
          resolveSlow = r;
        });
        return { ok: true, value: val };
      }
      return origGen(req, opts);
    }) as typeof engine.generate;

    const ctrl = new BuildWordController({
      hasProject: () => true,
      projectKey: () => "/cache/p",
      ws: () => [],
      engine: async () => ({ ok: true, value: engine }),
      index: () => undefined,
      warmAttestedWords: () => undefined,
      showFullFeatureNames: () => false,
      changed: () => {},
    });

    const p1 = ctrl.setRoot({
      key: "r1",
      entryGuid: "e-go",
      msaGuid: "m-go",
      form: "செல்",
      category: "v",
    });
    // Wait a tick so call 1 reaches engine.generate
    await new Promise((r) => setTimeout(r, 10));

    // Superseded by setAffixes before call 1 finishes
    const p2 = ctrl.setAffixes([
      { key: "a1", entryGuid: "e-pst", msaGuid: "m-pst", form: "-ற", gloss: "PST" },
    ]);
    await p2;
    expect(ctrl.state().affixes).toHaveLength(1);
    expect(ctrl.state().generating).toBe(false);

    // Resolving the stale call 1 must not clobber call 2's state
    resolveSlow({ ...outcome, workUnits: 999 });
    await p1;
    expect(ctrl.state().outcome?.workUnits).toBe(100);
    expect(ctrl.state().affixes).toHaveLength(1);

    // Empty category string "" is coerced to undefined so templates does not fail with bad_request
    await ctrl.setRoot({
      key: "r2",
      entryGuid: "e-go",
      msaGuid: "m-go",
      form: "செல்",
      category: "",
    });
    expect(ctrl.state().templatesError).toBeUndefined();

    // Unexpected rejection in engine() clears generating flag and surfaces error
    const failing = new BuildWordController({
      hasProject: () => true,
      projectKey: () => "/cache/p",
      ws: () => [],
      engine: async () => {
        throw new Error("boom");
      },
      index: () => undefined,
      warmAttestedWords: () => undefined,
      showFullFeatureNames: () => false,
      changed: () => {},
    });
    await failing.setRoot({
      key: "r3",
      entryGuid: "e-go",
      msaGuid: "m-go",
      form: "செல்",
      category: "v",
    });
    expect(failing.state().generating).toBe(false);
    expect(failing.state().error).toBe("boom");
  });
});

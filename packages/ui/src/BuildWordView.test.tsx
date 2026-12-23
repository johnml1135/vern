// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type {
  FeatureAbbreviations,
  GenerateOutcome,
  LexiconSearchRow,
  TemplatesOutcome,
} from "@vern/engine";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BuildWordView } from "./BuildWordView.tsx";
import { buildSurfaceSpanBreakdown, predictTemplateSlots } from "./build-word-helpers.ts";
import type { BuildWordMorpheme, BuildWordState, MorphemeSearchReply } from "./protocol.ts";

afterEach(cleanup);

const abbrs: FeatureAbbreviations = {
  standard: [
    { abbreviation: "PST", fullForm: "past" },
    { abbreviation: "3", fullForm: "third person" },
  ],
  grammar: [{ abbreviation: "pst", fullForm: "past", standard: true }],
  undefined: ["V-lnt"],
};

const rootChip: BuildWordMorpheme = {
  key: "root-1",
  entryGuid: "e-go",
  msaGuid: "m-go",
  msaClass: "MoStemMsa",
  form: "செல்",
  gloss: "go",
  category: "v",
  kind: "root",
};

const pstChip: BuildWordMorpheme = {
  key: "aff-1",
  entryGuid: "e-pst",
  msaGuid: "m-pst",
  msaClass: "MoInflAffMsa",
  form: "-ற",
  gloss: "PST",
  category: "v",
  slot: "medial-tense",
  kind: "suffix",
};

const m3Chip: BuildWordMorpheme = {
  key: "aff-2",
  entryGuid: "e-3sg",
  msaGuid: "m-3sg",
  msaClass: "MoInflAffMsa",
  form: "-ான்",
  gloss: "3SG.M.RAT",
  category: "v",
  slot: "terminal-PNG",
  kind: "suffix",
};

const templates: TemplatesOutcome = {
  pos: { abbreviation: "v", name: "Verb" },
  templates: [
    {
      name: "T-V",
      final: true,
      slots: [
        {
          name: "medial-tense",
          optional: false,
          zone: "suffix",
          affixes: [
            {
              ruleId: "m-pst",
              entryGuid: "e-pst",
              senseGuid: "s-pst",
              msaGuid: "m-pst",
              forms: ["-ன", "-ட", "-ற", "-த"],
              gloss: "PST",
              features: [
                {
                  feature: { id: "f-tense", label: "tense" },
                  value: { symbolic: [{ id: "v-pst", label: "pst" }] },
                },
              ],
            },
          ],
        },
        {
          name: "terminal-PNG",
          optional: false,
          zone: "suffix",
          affixes: [
            {
              ruleId: "m-3sg",
              entryGuid: "e-3sg",
              senseGuid: "s-3sg",
              msaGuid: "m-3sg",
              forms: ["-ான்"],
              gloss: "3SG.M.RAT",
              features: [],
            },
          ],
        },
        {
          name: "verb-clitic",
          optional: true,
          zone: "suffix",
          affixes: [
            {
              ruleId: "m-incl",
              entryGuid: "e-incl",
              senseGuid: "s-incl",
              msaGuid: "m-incl",
              forms: ["-ம்"],
              gloss: "CLITIC.INCL",
              features: [],
            },
          ],
        },
      ],
    },
  ],
};

const generatedOutcome: GenerateOutcome = {
  complete: true,
  stopReason: null,
  workUnits: 280,
  seedChoices: 1,
  traceSteps: 10,
  limits: { generationCap: 50_000_000, maxSeeds: 10_000, maxTraceSteps: 50_000 },
  seeds: [
    {
      seedKey: "r0/p0",
      traceTruncated: false,
      allomorphs: [
        {
          role: "root",
          entryGuid: "e-go",
          msaGuid: "m-go",
          allomorphId: 1,
          formGuid: "f-sen",
          shape: "சென்",
          ruleName: null,
        },
        {
          role: "rule",
          entryGuid: "e-3sg",
          msaGuid: "m-3sg",
          allomorphId: null,
          formGuid: null,
          shape: null,
          ruleName: null,
        },
        {
          role: "rule",
          entryGuid: "e-pst",
          msaGuid: "m-pst",
          allomorphId: null,
          formGuid: null,
          shape: null,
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
              rule: { kind: "morph", id: "m-pst", name: "PST", guid: "m-pst" },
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
                {
                  item: 1,
                  spans: [{ segments: [5, 8], offsets: [15, 24] }],
                  reason: null,
                  rule: null,
                },
                {
                  item: 2,
                  spans: [{ segments: [4, 5], offsets: [12, 15] }],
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
};

function okSearch(rows: LexiconSearchRow[]): MorphemeSearchReply {
  return {
    kind: "ok",
    outcome: {
      rows,
      totalMatched: rows.length,
      didYouMean: null,
      counts: { kind: {}, category: {}, slot: {} },
    },
    featureAbbreviations: abbrs,
  };
}

describe("build-word helpers", () => {
  it("ranks predicted next slots after already-selected affixes", () => {
    const { groups, missingRequiredSlots } = predictTemplateSlots(templates, [pstChip]);
    expect(groups[0]?.name).toBe("terminal-PNG");
    expect(groups[0]?.predictedNext).toBe(true);
    expect(groups.find((g) => g.name === "medial-tense")?.predictedNext).toBe(false);
    expect(missingRequiredSlots).toEqual(["terminal-PNG"]);
  });

  it("ranks predicted next slots independently for prefix-only and prefix+suffix templates (inner-to-outer)", () => {
    const prefixTemplates: TemplatesOutcome = {
      pos: { abbreviation: "v", name: "Verb" },
      templates: [
        {
          name: "T-PRE-SUF",
          final: true,
          slots: [
            {
              name: "subject",
              optional: false,
              zone: "prefix",
              affixes: [
                {
                  ruleId: "r-sm",
                  entryGuid: "e-sm",
                  msaGuid: "m-sm",
                  forms: ["ni-"],
                  gloss: "1SG",
                  features: [],
                },
              ],
            },
            {
              name: "tense",
              optional: false,
              zone: "prefix",
              affixes: [
                {
                  ruleId: "r-tm",
                  entryGuid: "e-tm",
                  msaGuid: "m-tm",
                  forms: ["na-"],
                  gloss: "PRS",
                  features: [],
                },
              ],
            },
            {
              name: "final-vowel",
              optional: false,
              zone: "suffix",
              affixes: [
                {
                  ruleId: "r-fv",
                  entryGuid: "e-fv",
                  msaGuid: "m-fv",
                  forms: ["-a"],
                  gloss: "FV",
                  features: [],
                },
              ],
            },
          ],
        },
      ],
    };
    const tmChip: BuildWordMorpheme = {
      key: "p1",
      entryGuid: "e-tm",
      msaGuid: "m-tm",
      form: "na-",
      gloss: "PRS",
      kind: "prefix",
    };
    const fvChip: BuildWordMorpheme = {
      key: "s1",
      entryGuid: "e-fv",
      msaGuid: "m-fv",
      form: "-a",
      gloss: "FV",
      kind: "suffix",
    };

    // Inner prefix (tense) selected -> outer prefix (subject) and suffix (final-vowel) remain predicted & missing
    const afterPrefix = predictTemplateSlots(prefixTemplates, [tmChip]);
    expect(afterPrefix.groups.find((g) => g.name === "subject")?.predictedNext).toBe(true);
    expect(afterPrefix.groups.find((g) => g.name === "tense")?.predictedNext).toBe(false);
    expect(afterPrefix.groups.find((g) => g.name === "final-vowel")?.predictedNext).toBe(true);
    expect(afterPrefix.missingRequiredSlots).toEqual(["subject", "final-vowel"]);

    // Adding suffix after inner prefix keeps outer prefix predicted (independent cursors)
    const afterBoth = predictTemplateSlots(prefixTemplates, [tmChip, fvChip]);
    expect(afterBoth.groups.find((g) => g.name === "subject")?.predictedNext).toBe(true);
    expect(afterBoth.groups.find((g) => g.name === "final-vowel")?.predictedNext).toBe(false);
    expect(afterBoth.missingRequiredSlots).toEqual(["subject"]);

    // Adding suffix first still keeps both prefix slots predicted
    const afterSuffixFirst = predictTemplateSlots(prefixTemplates, [fvChip]);
    expect(afterSuffixFirst.groups.find((g) => g.name === "tense")?.predictedNext).toBe(true);
    expect(afterSuffixFirst.groups.find((g) => g.name === "subject")?.predictedNext).toBe(true);
    expect(afterSuffixFirst.missingRequiredSlots).toEqual(["tense", "subject"]);
  });

  it("maps itemToChip offsets into colour-coded surface pieces", () => {
    const surf = generatedOutcome.seeds[0]?.surfaces[0];
    if (!surf) throw new Error("missing fixture surface");
    const breakdown = buildSurfaceSpanBreakdown(surf, [-1, 1, 0], 2);
    expect(breakdown?.pieces).toEqual([
      { text: "சென்", chipIndex: -1 },
      { text: "ற", chipIndex: 0 },
      { text: "ான்", chipIndex: 1 },
    ]);
  });
});

describe("BuildWordView", () => {
  it("renders empty states for no-project and no-generate", () => {
    const onNoop = vi.fn();
    render(
      <BuildWordView
        state={{ availability: "no-project", affixes: [] }}
        onSetRoot={onNoop}
        onSetAffixes={onNoop}
        onSearchMorphemes={async () => ({ kind: "no-project" })}
        onCopy={onNoop}
        onSearchWord={onNoop}
      />,
    );
    expect(screen.getByText(/No FieldWorks project is open/)).toBeTruthy();

    cleanup();
    render(
      <BuildWordView
        state={{ availability: "no-generate", affixes: [] }}
        onSetRoot={onNoop}
        onSetAffixes={onNoop}
        onSearchMorphemes={async () => ({ kind: "no-project" })}
        onCopy={onNoop}
        onSearchWord={onNoop}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("generate");
  });

  it("picks a root with lockedKind=root and warns cleanly on Added stem without MSA", async () => {
    const onSetRoot = vi.fn();
    const onSearchMorphemes = vi.fn(async () =>
      okSearch([
        {
          entryGuid: "sup_1",
          kind: "root",
          form: "புது",
          gloss: "new",
          matchedField: "form",
          matchedSpans: [],
          score: 0,
        },
        {
          entryGuid: "e-go",
          senseGuid: "s-go",
          msaGuid: "m-go",
          kind: "root",
          form: "செல்",
          gloss: "go",
          category: "v",
          matchedField: "form",
          matchedSpans: [],
          score: 0,
        },
      ]),
    );

    render(
      <BuildWordView
        state={{ availability: "ready", affixes: [] }}
        onSetRoot={onSetRoot}
        onSetAffixes={vi.fn()}
        onSearchMorphemes={onSearchMorphemes}
        onCopy={vi.fn()}
        onSearchWord={vi.fn()}
      />,
    );

    const rootInput = screen.getByLabelText("Root morpheme");
    fireEvent.change(rootInput, { target: { value: "பு" } });
    await screen.findByText("புது");
    expect(onSearchMorphemes).toHaveBeenCalledWith(expect.objectContaining({ kind: "root" }));

    // Picking Added stem without msaGuid shows clear note and does not call onSetRoot
    fireEvent.click(screen.getByText("புது"));
    expect(onSetRoot).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("Added stem without a FieldWorks MSA");

    // Picking grammar root selects it
    fireEvent.change(rootInput, { target: { value: "செல்" } });
    await screen.findByText("செல்");
    fireEvent.click(screen.getByText("செல்"));
    expect(onSetRoot).toHaveBeenCalledWith(
      expect.objectContaining({ entryGuid: "e-go", msaGuid: "m-go", form: "செல்" }),
    );
  });

  it("shows template slot predictions, supports add/remove/reorder, renders fern-green surface with spans, attested, Copy & Search (no Collect)", () => {
    const onSetAffixes = vi.fn();
    const onCopy = vi.fn();
    const onSearchWord = vi.fn();

    const state: BuildWordState = {
      availability: "ready",
      root: rootChip,
      affixes: [pstChip, m3Chip],
      templates,
      outcome: generatedOutcome,
      itemToChip: [-1, 1, 0],
      featureAbbreviations: abbrs,
      showFullFeatureNames: true,
    };

    render(
      <BuildWordView
        state={state}
        onSetRoot={vi.fn()}
        onSetAffixes={onSetAffixes}
        onSearchMorphemes={async () => okSearch([])}
        onCopy={onCopy}
        onSearchWord={onSearchWord}
        defaultPickerOpen
      />,
    );

    // Generated surface, spans, and attested badge
    expect(screen.getByText("சென்றான்")).toBeTruthy();
    expect(screen.getByText("attested")).toBeTruthy();
    const spansRegion = screen.getByLabelText("Morpheme spans");
    expect(within(spansRegion).getByText("சென்")).toBeTruthy();
    expect(within(spansRegion).getByText("ற")).toBeTruthy();
    expect(within(spansRegion).getByText("ான்")).toBeTruthy();

    // Actions: Copy word and Search for this word only (NO Collect word)
    expect(screen.queryByText(/Collect/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Copy word" }));
    expect(onCopy).toHaveBeenCalledWith("சென்றான்");

    fireEvent.click(screen.getByRole("button", { name: "Search for this word" }));
    expect(onSearchWord).toHaveBeenCalledWith("entry:e-go:m-go | msa:m-pst | msa:m-3sg");

    // showFullFeatureNames applies to template affix features ("past")
    expect(screen.getByText("past")).toBeTruthy();

    // Adding predicted affix from template picker
    fireEvent.click(screen.getByRole("button", { name: /-ம்/ }));
    expect(onSetAffixes).toHaveBeenCalledWith([
      pstChip,
      m3Chip,
      expect.objectContaining({ entryGuid: "e-incl", msaGuid: "m-incl" }),
    ]);

    // Keyboard move left on second affix chip (Alt+ArrowLeft)
    const chips = screen.getAllByRole("listitem");
    const m3Handle = within(chips[2] as HTMLElement).getByRole("button", { name: /-ான்/ });
    fireEvent.keyDown(m3Handle, { key: "ArrowLeft", altKey: true });
    expect(onSetAffixes).toHaveBeenLastCalledWith([m3Chip, pstChip]);

    // Remove first affix chip
    fireEvent.click(screen.getByRole("button", { name: "Remove PST" }));
    expect(onSetAffixes).toHaveBeenLastCalledWith([m3Chip]);
  });

  it("shows plain-language failure, 'no surface: check the slot order', expandable rule trace, and marks failed affix in picker", () => {
    const emptyOutcome: GenerateOutcome = {
      complete: true,
      stopReason: null,
      workUnits: 204,
      seedChoices: 2,
      traceSteps: 40,
      limits: { generationCap: 50_000_000, maxSeeds: 10_000, maxTraceSteps: 50_000 },
      seeds: [
        {
          seedKey: "r0/p0",
          traceTruncated: false,
          allomorphs: [
            {
              role: "root",
              entryGuid: "e-go",
              msaGuid: "m-go",
              allomorphId: 1,
              formGuid: "f1",
              shape: "சென்",
              ruleName: null,
            },
          ],
          surfaces: [],
        },
      ],
    };

    const { rerender } = render(
      <BuildWordView
        state={{
          availability: "ready",
          root: rootChip,
          affixes: [m3Chip, pstChip],
          templates,
          outcome: emptyOutcome,
        }}
        onSetRoot={vi.fn()}
        onSetAffixes={vi.fn()}
        onSearchMorphemes={async () => okSearch([])}
        onCopy={vi.fn()}
        onSearchWord={vi.fn()}
      />,
    );

    expect(screen.getByRole("alert").textContent).toContain("no surface: check the slot order");
    expect(screen.getByText("Which rule blocked it")).toBeTruthy();
    expect(screen.getByText(/Seeds tried:/)).toBeTruthy();

    // Now remove pstChip and open picker: pstChip should be marked failed
    rerender(
      <BuildWordView
        state={{
          availability: "ready",
          root: rootChip,
          affixes: [m3Chip],
          templates,
          outcome: emptyOutcome,
        }}
        onSetRoot={vi.fn()}
        onSetAffixes={vi.fn()}
        onSearchMorphemes={async () => okSearch([])}
        onCopy={vi.fn()}
        onSearchWord={vi.fn()}
        defaultPickerOpen
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add affix" }));
    expect(screen.getByText("no surface: check the slot order")).toBeTruthy();
  });

  it("shows fallback note when morphSpans has spans === null and shows allomorphs for multiple surfaces", () => {
    const multiOutcome: GenerateOutcome = {
      complete: true,
      stopReason: null,
      workUnits: 50,
      seedChoices: 2,
      traceSteps: 4,
      limits: { generationCap: 50_000_000, maxSeeds: 10_000, maxTraceSteps: 50_000 },
      seeds: [
        {
          seedKey: "r0/p0",
          traceTruncated: false,
          allomorphs: [
            {
              role: "root",
              entryGuid: "e-go",
              msaGuid: "m-go",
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
              morphSpans: [
                {
                  derivations: 1,
                  segmentCount: 8,
                  morphemes: [
                    {
                      item: 0,
                      spans: null,
                      reason: "span_lost_by_rule",
                      rule: { kind: "rewrite", id: "r1", name: "Nasal assimilation", guid: null },
                    },
                  ],
                  unattributed: [],
                },
              ],
            },
          ],
        },
        {
          seedKey: "r1/p0",
          traceTruncated: false,
          allomorphs: [
            {
              role: "root",
              entryGuid: "e-go",
              msaGuid: "m-go",
              allomorphId: 2,
              formGuid: "f2",
              shape: "செல்",
              ruleName: null,
            },
          ],
          surfaces: [{ surface: "செல்வான்", derivations: 1 }],
        },
      ],
    };

    render(
      <BuildWordView
        state={{
          availability: "ready",
          root: rootChip,
          affixes: [],
          outcome: multiOutcome,
        }}
        onSetRoot={vi.fn()}
        onSetAffixes={vi.fn()}
        onSearchMorphemes={async () => okSearch([])}
        onCopy={vi.fn()}
        onSearchWord={vi.fn()}
      />,
    );

    expect(
      screen.getByText(/Span unavailable for செல்: span_lost_by_rule \(Nasal assimilation\)/),
    ).toBeTruthy();
    expect(screen.getByText("Allomorphs: சென்")).toBeTruthy();
    expect(screen.getByText("Allomorphs: செல்")).toBeTruthy();
  });

  it("resets transient picker state when resetKey bumps", () => {
    const { rerender } = render(
      <BuildWordView
        state={{ availability: "ready", root: rootChip, affixes: [], resetKey: 1 }}
        onSetRoot={vi.fn()}
        onSetAffixes={vi.fn()}
        onSearchMorphemes={async () => okSearch([])}
        onCopy={vi.fn()}
        onSearchWord={vi.fn()}
        defaultPickerOpen
      />,
    );
    expect(screen.getByLabelText("Affix picker")).toBeTruthy();

    rerender(
      <BuildWordView
        state={{ availability: "ready", root: rootChip, affixes: [], resetKey: 2 }}
        onSetRoot={vi.fn()}
        onSetAffixes={vi.fn()}
        onSearchMorphemes={async () => okSearch([])}
        onCopy={vi.fn()}
        onSearchWord={vi.fn()}
        defaultPickerOpen
      />,
    );
    expect(screen.queryByLabelText("Affix picker")).toBeNull();
  });

  it("drops the root search of the old project when resetKey bumps (#639)", async () => {
    let answer: (r: MorphemeSearchReply) => void = () => {};
    const search = () =>
      new Promise<MorphemeSearchReply>((r) => {
        answer = r;
      });
    const view = (resetKey: number) => (
      <BuildWordView
        state={{ availability: "ready", affixes: [], resetKey }}
        onSetRoot={vi.fn()}
        onSetAffixes={vi.fn()}
        onSearchMorphemes={search}
        onCopy={vi.fn()}
        onSearchWord={vi.fn()}
      />
    );
    const { rerender } = render(view(1));
    fireEvent.change(screen.getByRole("combobox", { name: "Root morpheme" }), {
      target: { value: "go" },
    });
    rerender(view(2));
    await act(async () =>
      answer(
        okSearch([
          { entryGuid: "e-go", msaGuid: "m-go", form: "goer", kind: "root" } as LexiconSearchRow,
        ]),
      ),
    );
    expect(screen.queryByRole("listbox")).toBeNull();
    const box = screen.getByRole("combobox", { name: "Root morpheme" }) as HTMLInputElement;
    expect(box.value).toBe("");
  });

  it("supports HTML5 drag-and-drop chip reorder, empty-affix Search, trace steps/alternatives/unresolved, dynamic lang, and root switch category reset", async () => {
    const onSetAffixes = vi.fn();
    const onSearchWord = vi.fn();
    const onSearchMorphemes = vi.fn(async () => okSearch([]));

    const { container, rerender } = render(
      <BuildWordView
        state={{
          availability: "ready",
          ws: [{ id: "ta", kind: "vern", rtl: false, isDefault: true, ldml: "project" }],
          root: rootChip,
          affixes: [pstChip, m3Chip],
          templates,
          outcome: generatedOutcome,
          itemToChip: [-1, 1, 0],
        }}
        onSetRoot={vi.fn()}
        onSetAffixes={onSetAffixes}
        onSearchMorphemes={onSearchMorphemes}
        onCopy={vi.fn()}
        onSearchWord={onSearchWord}
        defaultPickerOpen
      />,
    );

    // Dynamic lang attribute comes from state.ws default vernacular, not hardcoded
    const surfEl = screen.getByText("சென்றான்");
    expect(surfEl.getAttribute("lang")).toBe("ta");

    // HTML5 drag-and-drop reorder: drag chip index 1 (m3Chip) onto chip index 0 (pstChip)
    const items = screen.getAllByRole("listitem");
    const dataTransfer = {
      effectAllowed: "",
      setData: vi.fn(),
      getData: () => "1",
    };
    fireEvent.dragStart(items[2] as HTMLElement, { dataTransfer });
    fireEvent.dragOver(items[1] as HTMLElement, { dataTransfer });
    fireEvent.drop(items[1] as HTMLElement, { dataTransfer });
    expect(onSetAffixes).toHaveBeenCalledWith([m3Chip, pstChip]);

    // Type in affix search and then switch root from verb ('v') to noun ('n'): affix search clears and category updates
    const affixInput = screen.getByLabelText("Search affixes") as HTMLInputElement;
    fireEvent.change(affixInput, { target: { value: "pst" } });
    expect(affixInput.value).toBe("pst");

    const nounRoot: BuildWordMorpheme = {
      key: "root-n1",
      entryGuid: "e-man",
      msaGuid: "m-man",
      msaClass: "MoStemMsa",
      form: "மனிதன்",
      gloss: "man",
      category: "n",
      kind: "root",
    };
    rerender(
      <BuildWordView
        state={{
          availability: "ready",
          ws: [{ id: "sw", kind: "vern", rtl: false, isDefault: true, ldml: "project" }],
          root: nounRoot,
          affixes: [],
          outcome: {
            complete: true,
            stopReason: null,
            workUnits: 10,
            seedChoices: 1,
            traceSteps: 2,
            limits: { generationCap: 50_000_000, maxSeeds: 10_000, maxTraceSteps: 50_000 },
            seeds: [
              {
                seedKey: "r0/p0",
                traceTruncated: false,
                allomorphs: [],
                surfaces: [{ surface: "மனிதன்", derivations: 1 }],
              },
            ],
          },
        }}
        onSetRoot={vi.fn()}
        onSetAffixes={onSetAffixes}
        onSearchMorphemes={onSearchMorphemes}
        onCopy={vi.fn()}
        onSearchWord={onSearchWord}
        defaultPickerOpen
      />,
    );

    expect(container.querySelector(".vern-bw-surface-text")?.getAttribute("lang")).toBe("sw");
    const newAffixInput = screen.getByLabelText("Search affixes") as HTMLInputElement;
    expect(newAffixInput.value).toBe("");
    fireEvent.change(newAffixInput, { target: { value: "pl" } });
    expect(onSearchMorphemes).toHaveBeenLastCalledWith(
      expect.objectContaining({ category: "n", query: "pl" }),
    );

    // Empty-affix Search for this word queries just the root
    fireEvent.click(screen.getByRole("button", { name: "Search for this word" }));
    expect(onSearchWord).toHaveBeenCalledWith("entry:e-man:m-man");

    // Trace <details> renders steps, alternatives, and stepsUnresolved
    rerender(
      <BuildWordView
        state={{
          availability: "ready",
          root: nounRoot,
          affixes: [],
          outcome: {
            complete: true,
            stopReason: null,
            workUnits: 5,
            seedChoices: 1,
            traceSteps: 3,
            limits: { generationCap: 50_000_000, maxSeeds: 10_000, maxTraceSteps: 50_000 },
            seeds: [
              {
                seedKey: "r0/p0",
                traceTruncated: true,
                allomorphs: [],
                surfaces: [],
              },
              {
                seedKey: "r1/p0",
                traceTruncated: false,
                allomorphs: [],
                surfaces: [
                  {
                    surface: "மனிதன்",
                    derivations: 2,
                    steps: [
                      {
                        stratum: "Morphology",
                        rule: { kind: "morph", id: "r-a", name: "RuleA", guid: null },
                        input: "a",
                        output: "b",
                      },
                    ],
                    alternatives: [
                      [
                        {
                          stratum: "Surface",
                          rule: { kind: "rewrite", id: "r-b", name: "RuleB", guid: null },
                          input: "b",
                          output: "c",
                        },
                      ],
                    ],
                    stepsUnresolved: true,
                  },
                ],
              },
            ],
          },
        }}
        onSetRoot={vi.fn()}
        onSetAffixes={onSetAffixes}
        onSearchMorphemes={onSearchMorphemes}
        onCopy={vi.fn()}
        onSearchWord={onSearchWord}
      />,
    );
    expect(screen.getByText("Rule trace")).toBeTruthy();
    expect(screen.getByText("RuleA")).toBeTruthy();
    expect(screen.getByText("Alternative 1:")).toBeTruthy();
    expect(screen.getByText("RuleB")).toBeTruthy();
    expect(screen.getByText("Derivation steps unresolved within trace budget.")).toBeTruthy();
    // Test 0-surface failure trace as well:
    rerender(
      <BuildWordView
        state={{
          availability: "ready",
          root: nounRoot,
          affixes: [],
          outcome: {
            complete: false,
            stopReason: "work_limit",
            workUnits: 5,
            seedChoices: 1,
            traceSteps: 3,
            limits: { generationCap: 50_000_000, maxSeeds: 10_000, maxTraceSteps: 50_000 },
            seeds: [
              {
                seedKey: "r0/p0",
                traceTruncated: true,
                allomorphs: [
                  {
                    role: "root",
                    entryGuid: "e",
                    msaGuid: "m",
                    allomorphId: 1,
                    formGuid: "f",
                    shape: "x",
                    ruleName: null,
                  },
                ],
                surfaces: [],
              },
            ],
          },
        }}
        onSetRoot={vi.fn()}
        onSetAffixes={onSetAffixes}
        onSearchMorphemes={onSearchMorphemes}
        onCopy={vi.fn()}
        onSearchWord={onSearchWord}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("work-step limit");
    expect(screen.getByText(/trace truncated/)).toBeTruthy();
    expect(screen.getByText(/Stop: work_limit/)).toBeTruthy();
  });
});

import type {
  GenerateAllomorph,
  GenerateStep,
  GenerateSurface,
  LexiconSearchRow,
  TemplateAffix,
} from "@vern/engine";
import type { Entry } from "@vern/fieldworks/types";
import { type DragEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  buildSearchQuery,
  buildSurfaceSpanBreakdown,
  chipColorVar,
  explainStopReason,
  formatCanonicalFeature,
  formatRuleName,
  predictTemplateSlots,
} from "./build-word-helpers.ts";
import { MorphemePicker, resolveFeatureDisplay } from "./MorphemePicker.tsx";
import { Alert, Badge, Button, Codicon, EmptyState, IconButton } from "./primitives/index.tsx";
import type {
  BuildWordMorpheme,
  BuildWordState,
  MorphemeSearchParams,
  MorphemeSearchReply,
} from "./protocol.ts";
import { defaultVern } from "./ws-text.tsx";
import "./primitives/theme.css";
import "./BuildWordView.css";

export interface BuildWordViewProps {
  state: BuildWordState;
  onSetRoot: (root: BuildWordMorpheme | undefined) => void;
  onSetAffixes: (affixes: BuildWordMorpheme[]) => void;
  onSearchMorphemes: (params: MorphemeSearchParams) => Promise<MorphemeSearchReply>;
  onEntryGet?: (id: string) => Promise<Entry | undefined>;
  onCopy: (text: string) => void;
  onSearchWord: (query: string) => void;
  /** Test/screenshot hook: pre-opens the predicted affix picker when mounted. */
  defaultPickerOpen?: boolean;
}

function uniqueKeys(items: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const count = (seen.get(item) ?? 0) + 1;
    seen.set(item, count);
    return count === 1 ? item : `${item}#${count}`;
  });
}

function describeAllomorphs(allomorphs: readonly GenerateAllomorph[]): string {
  return allomorphs
    .map((a) => a.shape ?? a.ruleName ?? (a.role === "root" ? "(root)" : "(affix)"))
    .join(" + ");
}

function renderRuleSteps(steps: readonly GenerateStep[], labelPrefix: string) {
  const keys = uniqueKeys(
    steps.map(
      (st) => `${labelPrefix}:${st.stratum}:${st.input}:${st.output}:${formatRuleName(st.rule)}`,
    ),
  );
  return (
    <ol className="vern-bw-steps">
      {steps.map((st, idx) => (
        <li key={keys[idx]} className="vern-bw-step">
          <span className="vern-bw-step-stratum">{st.stratum}</span>
          <span className="vern-bw-step-rule">{formatRuleName(st.rule)}</span>
          <span className="vern-bw-step-io">
            <code>{st.input}</code> → <code>{st.output}</code>
          </span>
        </li>
      ))}
    </ol>
  );
}

function hasSurfaceTrace(s: GenerateSurface): boolean {
  return Boolean(
    (s.steps && s.steps.length > 0) ||
      (s.alternatives && s.alternatives.length > 0) ||
      s.stepsUnresolved,
  );
}

function renderSurfaceTrace(s: GenerateSurface, keyPrefix: string) {
  const altKeys = uniqueKeys(
    (s.alternatives ?? []).map(
      (alt) => `${keyPrefix}:${alt.map((st) => formatRuleName(st.rule)).join(">")}`,
    ),
  );
  return (
    <>
      {s.steps && s.steps.length > 0 ? renderRuleSteps(s.steps, keyPrefix) : null}
      {s.alternatives && s.alternatives.length > 0
        ? s.alternatives.map((alt, aIdx) => (
            <div key={altKeys[aIdx]}>
              <div>Alternative {aIdx + 1}:</div>
              {renderRuleSteps(alt, `${altKeys[aIdx]}`)}
            </div>
          ))
        : null}
      {s.stepsUnresolved ? (
        <div className="vern-bw-trace-unresolved">
          Derivation steps unresolved within trace budget.
        </div>
      ) : null}
    </>
  );
}

export function BuildWordView({
  state,
  onSetRoot,
  onSetAffixes,
  onSearchMorphemes,
  onEntryGet,
  onCopy,
  onSearchWord,
  defaultPickerOpen = false,
}: BuildWordViewProps) {
  const [rootDraft, setRootDraft] = useState("");
  const [affixDraft, setAffixDraft] = useState("");
  const [pickerOpen, setPickerOpen] = useState(defaultPickerOpen);
  const [addedStemNote, setAddedStemNote] = useState<string | undefined>();
  const [copiedSurface, setCopiedSurface] = useState<string | undefined>();
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropTargetIndex, setDropTargetIndex] = useState<number | null>(null);
  const [failedAttempts, setFailedAttempts] = useState<Set<string>>(() => new Set());
  const chipSeq = useRef(0);
  const [settledResetKey, setSettledResetKey] = useState(state.resetKey);
  const [settledRootKey, setSettledRootKey] = useState(state.root?.key);

  if (settledResetKey !== state.resetKey) {
    setSettledResetKey(state.resetKey);
    setSettledRootKey(state.root?.key);
    setRootDraft("");
    setAffixDraft("");
    setPickerOpen(false);
    setAddedStemNote(undefined);
    setCopiedSurface(undefined);
    setFailedAttempts(new Set());
  } else if (settledRootKey !== state.root?.key) {
    setSettledRootKey(state.root?.key);
    setAffixDraft("");
  }

  const nextKey = (entryGuid: string, msaGuid: string) =>
    `${entryGuid}:${msaGuid}#${++chipSeq.current}`;

  const surfaces = useMemo(() => {
    const out: {
      key: string;
      seedKey: string;
      allomorphs: readonly GenerateAllomorph[];
      surface: GenerateSurface;
    }[] = [];
    for (const seed of state.outcome?.seeds ?? []) {
      for (const surface of seed.surfaces) {
        out.push({
          key: `${seed.seedKey}:${surface.surface}`,
          seedKey: seed.seedKey,
          allomorphs: seed.allomorphs,
          surface,
        });
      }
    }
    const keys = uniqueKeys(out.map((o) => o.key));
    return out.map((o, i) => ({ ...o, key: keys[i] ?? o.key }));
  }, [state.outcome]);

  // Remember combinations that produced 0 surfaces so the predicted picker can mark them.
  const comboSignature = useMemo(() => {
    if (!state.root) return "";
    return [
      `${state.root.entryGuid}:${state.root.msaGuid}`,
      ...state.affixes.map((a) => `${a.entryGuid}:${a.msaGuid}`),
    ].join("|");
  }, [state.root, state.affixes]);

  useEffect(() => {
    if (
      state.root &&
      state.affixes.length > 0 &&
      state.outcome &&
      !state.generating &&
      surfaces.length === 0 &&
      comboSignature !== ""
    ) {
      setFailedAttempts((prev) => {
        if (prev.has(comboSignature)) return prev;
        const next = new Set(prev);
        next.add(comboSignature);
        return next;
      });
    }
  }, [
    state.root,
    state.affixes.length,
    state.outcome,
    state.generating,
    surfaces.length,
    comboSignature,
  ]);

  const { groups: predictedSlots, missingRequiredSlots } = useMemo(
    () => predictTemplateSlots(state.templates, state.affixes),
    [state.templates, state.affixes],
  );
  const vernWs = useMemo(() => defaultVern(state.ws ?? []), [state.ws]);

  if (state.availability === "no-project") {
    return (
      <div className="vern-bw">
        <EmptyState icon="symbol-structure">
          No FieldWorks project is open. Pick a FieldWorks project or download the sample grammar to
          build words.
        </EmptyState>
      </div>
    );
  }

  if (state.availability === "no-generate") {
    return (
      <div className="vern-bw">
        <Alert tone="error">
          This PanGloss engine does not support word generation (`generate` capability missing).
        </Alert>
      </div>
    );
  }

  const handlePickRoot = (row: LexiconSearchRow) => {
    if (!row.entryGuid || !row.msaGuid) {
      setAddedStemNote(
        `"${row.form}" is an Added stem without a FieldWorks MSA, so Build a Word cannot synthesize from it yet. Pick an entry from the FieldWorks grammar.`,
      );
      return;
    }
    setAddedStemNote(undefined);
    setCopiedSurface(undefined);
    setFailedAttempts(new Set());
    onSetRoot({
      key: nextKey(row.entryGuid, row.msaGuid),
      entryGuid: row.entryGuid,
      msaGuid: row.msaGuid,
      msaClass: "MoStemMsa",
      form: row.form,
      ...(row.gloss !== undefined ? { gloss: row.gloss } : {}),
      ...(row.category !== undefined ? { category: row.category } : {}),
      ...(row.slot !== undefined ? { slot: row.slot } : {}),
      kind: row.kind,
      ...(row.features !== undefined ? { features: row.features } : {}),
    });
    setRootDraft("");
    setAffixDraft("");
    setPickerOpen(true);
  };

  const handleAddAffix = (affix: BuildWordMorpheme) => {
    setCopiedSurface(undefined);
    onSetAffixes([...state.affixes, affix]);
  };

  const handlePickPredictedAffix = (slotName: string, affix: TemplateAffix) => {
    if (!affix.entryGuid || !affix.msaGuid) return;
    handleAddAffix({
      key: nextKey(affix.entryGuid, affix.msaGuid),
      entryGuid: affix.entryGuid,
      msaGuid: affix.msaGuid,
      form: affix.forms.join(" / "),
      ...(affix.gloss !== undefined ? { gloss: affix.gloss } : {}),
      ...(state.root?.category ? { category: state.root.category } : {}),
      slot: slotName,
      features: affix.features.map(formatCanonicalFeature),
    });
  };

  const handlePickSearchAffix = (row: LexiconSearchRow) => {
    if (row.kind === "root") {
      setAddedStemNote("Pick an affix here — roots go in Step 1 above.");
      return;
    }
    if (!row.entryGuid || !row.msaGuid) {
      setAddedStemNote(`"${row.form}" has no FieldWorks MSA identity for generation.`);
      return;
    }
    setAddedStemNote(undefined);
    handleAddAffix({
      key: nextKey(row.entryGuid, row.msaGuid),
      entryGuid: row.entryGuid,
      msaGuid: row.msaGuid,
      form: row.form,
      ...(row.gloss !== undefined ? { gloss: row.gloss } : {}),
      ...(row.category !== undefined ? { category: row.category } : {}),
      ...(row.slot !== undefined ? { slot: row.slot } : {}),
      kind: row.kind,
      ...(row.features !== undefined ? { features: row.features } : {}),
    });
    setAffixDraft("");
  };

  const moveAffix = (from: number, to: number) => {
    if (
      from === to ||
      from < 0 ||
      to < 0 ||
      from >= state.affixes.length ||
      to >= state.affixes.length
    ) {
      return;
    }
    const next = [...state.affixes];
    const [moved] = next.splice(from, 1);
    if (!moved) return;
    next.splice(to, 0, moved);
    setCopiedSurface(undefined);
    onSetAffixes(next);
  };

  const removeAffix = (index: number) => {
    const next = state.affixes.filter((_, i) => i !== index);
    setCopiedSurface(undefined);
    onSetAffixes(next);
  };

  const handleChipKeyDown = (index: number, e: KeyboardEvent<HTMLElement>) => {
    if (e.altKey && e.key === "ArrowLeft") {
      e.preventDefault();
      moveAffix(index, index - 1);
    } else if (e.altKey && e.key === "ArrowRight") {
      e.preventDefault();
      moveAffix(index, index + 1);
    }
  };

  const handleDragStart = (index: number, e: DragEvent<HTMLElement>) => {
    setDragIndex(index);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(index));
  };

  const handleDrop = (targetIndex: number, e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    const raw = e.dataTransfer.getData("text/plain");
    const from = dragIndex ?? (raw !== "" ? Number(raw) : -1);
    setDragIndex(null);
    setDropTargetIndex(null);
    if (Number.isInteger(from) && from >= 0) moveAffix(from, targetIndex);
  };

  const primarySurface = surfaces[0]?.surface.surface;
  const searchQuery = buildSearchQuery(state.root, state.affixes, primarySurface);

  const wouldFailKey = (entryGuid: string | undefined, msaGuid: string | undefined) => {
    if (!state.root || !entryGuid || !msaGuid) return false;
    const candidateSig = [
      `${state.root.entryGuid}:${state.root.msaGuid}`,
      ...state.affixes.map((a) => `${a.entryGuid}:${a.msaGuid}`),
      `${entryGuid}:${msaGuid}`,
    ].join("|");
    return failedAttempts.has(candidateSig);
  };

  return (
    <div className="vern-bw">
      <section className="vern-bw-section" aria-label="Step 1: Root">
        <div className="vern-bw-step-heading">1. Root</div>
        {/* A new project or grammar gets a new picker: no filter, row or late reply of the old one stays. */}
        <MorphemePicker
          key={state.resetKey}
          value={rootDraft}
          onChange={setRootDraft}
          onSearch={onSearchMorphemes}
          onPick={handlePickRoot}
          onEntryGet={onEntryGet}
          entryWs={state.ws}
          featureAbbreviations={state.featureAbbreviations}
          showFullFeatureNames={state.showFullFeatureNames}
          lockedKind="root"
          collapsibleFilters
          defaultFiltersOpen={false}
          resetKey={state.resetKey}
          label="Root morpheme"
          placeholder="Find a root by form, gloss, or feature..."
        />
        {addedStemNote ? <Alert>{addedStemNote}</Alert> : null}
      </section>

      {state.root ? (
        <>
          <section className="vern-bw-section" aria-label="Step 2: Morphemes">
            <div className="vern-bw-step-heading">
              <span>2. Morphemes</span>
              {state.root.category ? (
                <Badge title="Root category">{state.root.category}</Badge>
              ) : null}
            </div>
            <ul className="vern-bw-chips" aria-label="Word morphemes">
              <li
                className="vern-bw-chip vern-bw-chip-root"
                style={{ borderColor: chipColorVar(-1) }}
              >
                <span
                  className="vern-bw-chip-dot"
                  style={{ background: chipColorVar(-1) }}
                  aria-hidden="true"
                />
                <span className="vern-bw-chip-form">{state.root.form}</span>
                {state.root.gloss ? (
                  <span className="vern-bw-chip-gloss">'{state.root.gloss}'</span>
                ) : null}
                <IconButton
                  icon="close"
                  label={`Clear root ${state.root.form}`}
                  onClick={() => {
                    setPickerOpen(false);
                    setFailedAttempts(new Set());
                    onSetRoot(undefined);
                  }}
                />
              </li>

              {state.affixes.map((affix, idx) => {
                const color = chipColorVar(idx);
                return (
                  <li
                    key={affix.key}
                    draggable
                    data-dragging={dragIndex === idx ? "true" : undefined}
                    data-drop-target={dropTargetIndex === idx ? "true" : undefined}
                    className="vern-bw-chip"
                    style={{ borderColor: color }}
                    onDragStart={(e) => handleDragStart(idx, e)}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDropTargetIndex(idx);
                    }}
                    onDragLeave={() => setDropTargetIndex((cur) => (cur === idx ? null : cur))}
                    onDrop={(e) => handleDrop(idx, e)}
                    onDragEnd={() => {
                      setDragIndex(null);
                      setDropTargetIndex(null);
                    }}
                  >
                    <button
                      type="button"
                      className="vern-bw-chip-handle"
                      title="Drag to reorder, or press Alt+Left / Alt+Right"
                      onKeyDown={(e) => handleChipKeyDown(idx, e)}
                    >
                      <span
                        className="vern-bw-chip-dot"
                        style={{ background: color }}
                        aria-hidden="true"
                      />
                      <span className="vern-bw-chip-form">{affix.form}</span>
                      {affix.gloss ? (
                        <span className="vern-bw-chip-gloss">'{affix.gloss}'</span>
                      ) : null}
                      {affix.slot ? <span className="vern-bw-chip-slot">{affix.slot}</span> : null}
                    </button>
                    <IconButton
                      icon="close"
                      label={`Remove ${affix.gloss ?? affix.form}`}
                      onClick={() => removeAffix(idx)}
                    />
                  </li>
                );
              })}

              <li>
                <button
                  type="button"
                  className="vern-btn vern-bw-add-btn"
                  data-variant="secondary"
                  aria-label="Add affix"
                  aria-expanded={pickerOpen}
                  onClick={() => setPickerOpen((o) => !o)}
                >
                  <Codicon name={pickerOpen ? "chevron-up" : "add"} />
                  <span>Add affix</span>
                </button>
              </li>
            </ul>

            {pickerOpen ? (
              <section className="vern-bw-affix-picker" aria-label="Affix picker">
                <div className="vern-bw-affix-search">
                  <MorphemePicker
                    key={`${state.root.key}:${state.root.category ?? ""}`}
                    value={affixDraft}
                    onChange={setAffixDraft}
                    onSearch={onSearchMorphemes}
                    onPick={handlePickSearchAffix}
                    onEntryGet={onEntryGet}
                    entryWs={state.ws}
                    featureAbbreviations={state.featureAbbreviations}
                    showFullFeatureNames={state.showFullFeatureNames}
                    initialFilter={
                      state.root.category ? { category: state.root.category } : undefined
                    }
                    collapsibleFilters
                    defaultFiltersOpen={false}
                    resetKey={state.resetKey}
                    label="Search affixes"
                    placeholder="Find affix by form, gloss, or feature (FP1, PST, 3SG.M)..."
                  />
                </div>

                {state.templatesError ? <Alert tone="error">{state.templatesError}</Alert> : null}

                {predictedSlots.length > 0 ? (
                  <section className="vern-bw-slots" aria-label="Template slots">
                    {predictedSlots.map((slot) => (
                      <div
                        key={slot.key}
                        className="vern-bw-slot-group"
                        data-predicted={slot.predictedNext ? "true" : "false"}
                      >
                        <div className="vern-bw-slot-header">
                          <span className="vern-bw-slot-name">{slot.name}</span>
                          <span className="vern-bw-slot-meta">
                            {slot.optional ? "optional" : "required"} · {slot.zone}
                            {slot.predictedNext ? " · next" : ""}
                          </span>
                        </div>
                        <div className="vern-bw-slot-affixes">
                          {slot.affixes.map((a) => {
                            const failed = wouldFailKey(a.entryGuid, a.msaGuid);
                            const feats = a.features.map(formatCanonicalFeature);
                            return (
                              <button
                                key={`${slot.key}:${a.ruleId}:${a.senseGuid ?? ""}`}
                                type="button"
                                className="vern-bw-affix-option"
                                data-failed={failed ? "true" : undefined}
                                disabled={!a.entryGuid || !a.msaGuid}
                                onClick={() => handlePickPredictedAffix(slot.name, a)}
                              >
                                <span className="vern-bw-affix-forms">
                                  {a.forms.join(" / ") || "(null)"}
                                </span>
                                {a.gloss ? (
                                  <span className="vern-bw-affix-gloss">'{a.gloss}'</span>
                                ) : null}
                                {feats.map((raw) => {
                                  const disp = resolveFeatureDisplay(
                                    raw,
                                    state.featureAbbreviations,
                                  );
                                  const text =
                                    state.showFullFeatureNames && disp.fullForm
                                      ? disp.fullForm
                                      : disp.raw;
                                  return (
                                    <span
                                      key={raw}
                                      className="vern-morpheme-feature"
                                      data-undefined={disp.isUndefined ? "true" : undefined}
                                      title={disp.fullForm ?? raw}
                                    >
                                      {text}
                                    </span>
                                  );
                                })}
                                {failed ? (
                                  <span className="vern-bw-affix-failed">
                                    no surface: check the slot order
                                  </span>
                                ) : null}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </section>
                ) : null}
              </section>
            ) : null}
          </section>

          <section className="vern-bw-section" aria-label="Step 3: Generated word">
            <div className="vern-bw-step-heading">3. Generated word</div>

            {state.error ? <Alert tone="error">{state.error}</Alert> : null}
            {state.generating ? <div className="vern-bw-generating">Generating…</div> : null}

            {!state.generating && surfaces.length > 0 ? (
              <div className="vern-bw-surfaces">
                {surfaces.map((entry) => {
                  const breakdown = buildSurfaceSpanBreakdown(
                    entry.surface,
                    state.itemToChip,
                    state.affixes.length,
                  );
                  const pieceKeys = breakdown
                    ? uniqueKeys(breakdown.pieces.map((p) => `${p.chipIndex ?? "u"}:${p.text}`))
                    : [];
                  const nullKeys = breakdown
                    ? uniqueKeys(
                        breakdown.nullMorphemes.map((n) => `${n.chipIndex}:${n.reason ?? "null"}`),
                      )
                    : [];
                  const unattrKeys = breakdown
                    ? uniqueKeys(breakdown.unattributed.map((u) => `${u.reason}:${u.text}`))
                    : [];
                  const multi = surfaces.length > 1;
                  return (
                    <div key={entry.key} className="vern-bw-surface-card">
                      <div className="vern-bw-surface-row">
                        <span
                          className="vern-bw-surface-text"
                          lang={vernWs?.id || undefined}
                          dir={vernWs?.rtl ? "rtl" : undefined}
                        >
                          {entry.surface.surface}
                        </span>
                        {entry.surface.attested === true ? (
                          <span className="vern-pill" data-tone="ok">
                            <Codicon name="check" />
                            <span>attested</span>
                          </span>
                        ) : null}
                        {entry.surface.derivations > 1 ? (
                          <Badge title="Derivations reaching this surface">
                            {entry.surface.derivations} derivations
                          </Badge>
                        ) : null}
                      </div>

                      {breakdown && breakdown.pieces.length > 0 ? (
                        <section className="vern-bw-spans" aria-label="Morpheme spans">
                          {breakdown.pieces.map((p, pIdx) => (
                            <span
                              key={pieceKeys[pIdx]}
                              className="vern-bw-span-piece"
                              style={{
                                borderBottomColor:
                                  p.chipIndex !== null
                                    ? chipColorVar(p.chipIndex)
                                    : "var(--vern-muted)",
                                color:
                                  p.chipIndex !== null
                                    ? chipColorVar(p.chipIndex)
                                    : "var(--vern-muted)",
                              }}
                            >
                              {p.text}
                            </span>
                          ))}
                        </section>
                      ) : null}

                      {breakdown &&
                      (breakdown.nullMorphemes.length > 0 || breakdown.unattributed.length > 0) ? (
                        <div className="vern-bw-span-notes">
                          {breakdown.nullMorphemes.map((n, nIdx) => {
                            const label =
                              n.chipIndex < 0
                                ? (state.root?.form ?? "root")
                                : (state.affixes[n.chipIndex]?.gloss ??
                                  state.affixes[n.chipIndex]?.form ??
                                  `affix ${n.chipIndex + 1}`);
                            return (
                              <div key={nullKeys[nIdx]} className="vern-bw-span-note">
                                Span unavailable for {label}: {n.reason ?? "unattributed"}
                                {n.rule ? ` (${formatRuleName(n.rule)})` : ""}
                              </div>
                            );
                          })}
                          {breakdown.unattributed.map((u, uIdx) => (
                            <div key={unattrKeys[uIdx]} className="vern-bw-span-note">
                              Unattributed{u.text ? ` "${u.text}"` : ""}: {u.reason}
                              {u.rule ? ` (${formatRuleName(u.rule)})` : ""}
                            </div>
                          ))}
                        </div>
                      ) : null}

                      {multi ? (
                        <div className="vern-bw-allomorphs">
                          Allomorphs: {describeAllomorphs(entry.allomorphs)}
                        </div>
                      ) : null}
                      {hasSurfaceTrace(entry.surface) ? (
                        <details className="vern-bw-trace">
                          <summary>Rule trace</summary>
                          <div className="vern-bw-trace-body">
                            {renderSurfaceTrace(entry.surface, entry.key)}
                          </div>
                        </details>
                      ) : null}
                    </div>
                  );
                })}

                <div className="vern-bw-actions">
                  <Button
                    icon="copy"
                    variant="primary"
                    onClick={() => {
                      if (!primarySurface) return;
                      onCopy(primarySurface);
                      setCopiedSurface(primarySurface);
                    }}
                  >
                    {copiedSurface === primarySurface ? "Copied" : "Copy word"}
                  </Button>
                  <Button
                    icon="search"
                    variant="secondary"
                    onClick={() => onSearchWord(searchQuery)}
                  >
                    Search for this word
                  </Button>
                </div>
              </div>
            ) : null}

            {!state.generating && state.outcome && surfaces.length === 0 ? (
              <div className="vern-bw-failure">
                <Alert tone="error">{explainStopReason(state.outcome, missingRequiredSlots)}</Alert>
                <details className="vern-bw-trace">
                  <summary>Which rule blocked it</summary>
                  <div className="vern-bw-trace-body">
                    <div className="vern-bw-trace-stats">
                      Seeds tried: {state.outcome.seedChoices} · Work units:{" "}
                      {state.outcome.workUnits} · Trace steps: {state.outcome.traceSteps}
                      {state.outcome.stopReason ? ` · Stop: ${state.outcome.stopReason}` : ""}
                    </div>
                    {state.outcome.seeds.map((seed) => {
                      const surfKeys = uniqueKeys(
                        seed.surfaces.map((s) => `${seed.seedKey}:${s.surface}`),
                      );
                      return (
                        <div key={seed.seedKey} className="vern-bw-trace-seed">
                          <div className="vern-bw-trace-seed-head">
                            Seed <code>{seed.seedKey}</code>: {describeAllomorphs(seed.allomorphs)}
                            {seed.traceTruncated ? " (trace truncated)" : ""}
                          </div>
                          {seed.surfaces.map((s, sIdx) => (
                            <div key={surfKeys[sIdx]}>
                              {renderSurfaceTrace(s, `${seed.seedKey}-${surfKeys[sIdx]}`)}
                            </div>
                          ))}
                        </div>
                      );
                    })}
                    {state.outcome.seeds.length === 0 ? (
                      <div className="vern-bw-trace-empty">
                        No seeds reached synthesis for this combination.
                      </div>
                    ) : null}
                  </div>
                </details>
                {state.root ? (
                  <div className="vern-bw-actions">
                    <Button
                      icon="search"
                      variant="secondary"
                      onClick={() => onSearchWord(searchQuery)}
                    >
                      Search for this word
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>
        </>
      ) : (
        <EmptyState icon="symbol-misc">
          Choose a root morpheme above, then add inflectional affixes from the grammar templates.
        </EmptyState>
      )}
    </div>
  );
}

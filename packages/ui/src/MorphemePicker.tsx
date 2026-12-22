import type {
  FeatureAbbreviations,
  LexiconFacetCounts,
  LexiconMorphemeKind,
  LexiconSearchRow,
  MatchedSpan,
} from "@vern/engine";
import { ADDED_STEMS_NOTE } from "@vern/engine/added-stems-note";
import { utf8ByteLength, utf8SpansToUtf16 } from "@vern/engine/spans";
import type { Entry, WsInfo } from "@vern/fieldworks/types";
import {
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { EntryCard } from "./EntryCard.tsx";
import { snapToGraphemes } from "./graphemes.ts";
import { Alert, Badge, IconButton, TextField } from "./primitives/index.tsx";
import type { MorphemeSearchParams, MorphemeSearchReply } from "./protocol.ts";
import "./primitives/theme.css";
import "./MorphemePicker.css";

function uniqueKeys(items: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const count = (seen.get(item) ?? 0) + 1;
    seen.set(item, count);
    return count === 1 ? item : `${item}#${count}`;
  });
}

export interface MorphemeFilter {
  kind?: LexiconMorphemeKind;
  category?: string;
  slot?: string;
}

export interface MorphemePickerProps {
  value: string;
  onChange: (value: string) => void;
  onSearch: (params: MorphemeSearchParams) => Promise<MorphemeSearchReply>;
  onPick: (row: LexiconSearchRow) => void;
  /** Called when Enter is pressed in the input with no active dropdown row. */
  onEnter?: () => void;
  /** Host entry lookup for EntryCard hover/focus preview (`entry.get`). */
  onEntryGet?: (id: string) => Promise<Entry | undefined>;
  /** Writing systems passed to EntryCard previews. */
  entryWs?: readonly WsInfo[];
  /** Grammar + Leipzig feature abbreviations for small-caps tooltips and full names. */
  featureAbbreviations?: FeatureAbbreviations;
  /** Mirrors `vern.morphemes.showFullFeatureNames` (default false). */
  showFullFeatureNames?: boolean;
  /** Locks the Kind filter for Build a Word (#292). */
  lockedKind?: LexiconMorphemeKind;
  /** Initial Kind / Category / Slot filters. */
  initialFilter?: MorphemeFilter;
  /** Accessible label for the input box. */
  label?: string;
  placeholder?: string;
  /** When true (e.g. free-text `entry:` / `root.class:` / `|` syntax), suppresses opening the morpheme popup. */
  suppressDropdown?: (value: string) => boolean;
  /** Show a `...` toggle button to collapse/expand Kind/Category/Slot filters. Default true. */
  collapsibleFilters?: boolean;
  /** Whether the filter row starts expanded. Default true. */
  defaultFiltersOpen?: boolean;
  /** Optional seed for test automation to populate and open the picker dropdown. */
  seed?: MorphemeSearchParams;
  /** Incrementing or changing this key clears entry/abbreviation caches (e.g. on grammar reload). */
  resetKey?: string | number;
  /** Incrementing this key closes any open dropdown (e.g. when submitting a search). */
  dismissKey?: number;
  /** Optional button placed at the right end of the input row (e.g. Search/Cancel in SearchView). */
  trailingAction?: ReactNode;
}

export interface FeatureDisplay {
  raw: string;
  fullForm?: string;
  isUndefined: boolean;
}

const stripCombining = (s: string) => s.normalize("NFD").replace(/\p{M}+/gu, "");

/** Resolves a feature token against `inventory.featureAbbreviations` (`grammar[abbr] ?? standard[abbr]`). */
export function resolveFeatureDisplay(raw: string, abbrs?: FeatureAbbreviations): FeatureDisplay {
  const trimmed = raw.trim();
  const colon = trimmed.indexOf(":");
  const candidates = colon >= 0 ? [trimmed.slice(colon + 1).trim(), trimmed] : [trimmed];
  const undefSet = new Set((abbrs?.undefined ?? []).map((u) => u.toLowerCase()));

  let fullForm: string | undefined;
  let isUndefined = false;

  for (const key of candidates) {
    if (!key) continue;
    const lower = key.toLowerCase();
    if (undefSet.has(lower)) isUndefined = true;
    const g = abbrs?.grammar.find((x) => x.abbreviation.toLowerCase() === lower);
    if (g) {
      if (!g.standard) isUndefined = true;
      if (g.fullForm && fullForm === undefined) fullForm = g.fullForm;
    }
    if (fullForm === undefined) {
      const s = abbrs?.standard.find((x) => x.abbreviation.toLowerCase() === lower);
      if (s) fullForm = s.fullForm;
    }
  }

  return {
    raw,
    ...(fullForm !== undefined ? { fullForm } : {}),
    isUndefined,
  };
}

/**
 * Picks the element of `allomorphs` or `features` that best matches `matchedSpans` and `query`
 * (since PanGloss returns spans into the matched item without its array index).
 */
export function pickMatchedElementIndex(
  items: readonly string[],
  spans: readonly MatchedSpan[],
  query: string,
): number {
  if (items.length === 0) return -1;
  if (spans.length === 0) return 0;
  const maxEnd = Math.max(...spans.map((s) => s.end));
  const qNorm = stripCombining(query.trim()).toLowerCase();

  let bestIndex = -1;
  let bestScore = -1;
  for (let i = 0; i < items.length; i++) {
    const nfc = (items[i] ?? "").normalize("NFC");
    if (utf8ByteLength(nfc) < maxEnd) continue;
    const u16 = utf8SpansToUtf16(nfc, spans);
    const sliced = u16.map((s) => nfc.slice(s.start, s.end)).join("");
    let score = 0;
    if (qNorm !== "") {
      const sNorm = stripCombining(sliced).toLowerCase();
      if (sliced === query.trim()) score = 4;
      else if (sNorm === qNorm) score = 3;
      else if (sNorm.includes(qNorm) || qNorm.includes(sNorm)) score = 2;
      else if (stripCombining(nfc).toLowerCase().includes(qNorm)) score = 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }
  return Math.max(bestIndex, 0);
}

function mergeRanges(ranges: readonly [number, number][]): [number, number][] {
  if (ranges.length === 0) return [];
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: [number, number][] = [];
  for (const [start, end] of sorted) {
    if (end <= start) continue;
    const prev = out[out.length - 1];
    if (prev && start <= prev[1]) prev[1] = Math.max(prev[1], end);
    else out.push([start, end]);
  }
  return out;
}

/** Renders NFC text with UTF-8 `matchedSpans` converted to UTF-16 and snapped to whole grapheme clusters. */
function HighlightText({ text, spans }: { text: string; spans: readonly MatchedSpan[] }) {
  if (spans.length === 0) return <>{text}</>;
  const nfc = text.normalize("NFC");
  const utf16 = utf8SpansToUtf16(nfc, spans);
  if (utf16.length === 0) return <>{nfc}</>;
  const merged = mergeRanges(utf16.map((s) => snapToGraphemes(nfc, s.start, s.end)));
  if (merged.length === 0) return <>{nfc}</>;
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor)
      parts.push(<Fragment key={`t-${cursor}`}>{nfc.slice(cursor, start)}</Fragment>);
    parts.push(
      <mark key={`m-${start}`} className="vern-morpheme-match">
        {nfc.slice(start, end)}
      </mark>,
    );
    cursor = end;
  }
  if (cursor < nfc.length) parts.push(<Fragment key={`t-${cursor}`}>{nfc.slice(cursor)}</Fragment>);
  return <>{parts}</>;
}

function facetOptions(
  counts: Record<string, number> | undefined,
  selected: string | undefined,
): [string, number][] {
  const map = new Map<string, number>();
  if (counts) {
    for (const [k, n] of Object.entries(counts)) {
      if (n > 0) map.set(k, n);
    }
  }
  if (selected && !map.has(selected)) map.set(selected, 0);
  return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

export function MorphemePicker({
  value,
  onChange,
  onSearch,
  onPick,
  onEnter,
  onEntryGet,
  entryWs = [],
  featureAbbreviations,
  showFullFeatureNames = false,
  lockedKind,
  initialFilter,
  label = "Morpheme",
  placeholder = "Search morpheme form, gloss, or feature...",
  suppressDropdown,
  collapsibleFilters = true,
  defaultFiltersOpen = true,
  seed,
  resetKey,
  dismissKey,
  trailingAction,
}: MorphemePickerProps) {
  const baseId = useId();
  const listId = `${baseId}-list`;
  const optId = (i: number) => `${baseId}-opt-${i}`;

  const containerRef = useRef<HTMLDivElement>(null);
  const trailingRef = useRef<HTMLSpanElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const asked = useRef(0);

  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [kind, setKind] = useState<LexiconMorphemeKind | undefined>(
    lockedKind ?? initialFilter?.kind,
  );
  const [category, setCategory] = useState<string | undefined>(initialFilter?.category);
  const [slot, setSlot] = useState<string | undefined>(initialFilter?.slot);
  const [filtersOpen, setFiltersOpen] = useState(defaultFiltersOpen);

  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [hoveredIndex, setHoveredIndex] = useState(-1);
  const [reply, setReply] = useState<MorphemeSearchReply | undefined>();
  const [counts, setCounts] = useState<LexiconFacetCounts | undefined>();
  const [loadedAbbrs, setLoadedAbbrs] = useState<FeatureAbbreviations | undefined>();
  const [settledResetKey, setSettledResetKey] = useState(resetKey);

  const effectiveKind = lockedKind ?? kind;
  const effectiveAbbrs = featureAbbreviations ?? loadedAbbrs;

  const entryCache = useRef(new Map<string, Entry | null>());
  const [previewEntry, setPreviewEntry] = useState<{
    entryGuid: string;
    entry: Entry;
  } | null>(null);

  const isResetting = settledResetKey !== resetKey;
  if (isResetting) {
    setSettledResetKey(resetKey);
    setLoadedAbbrs(undefined);
    setPreviewEntry(null);
    setReply(undefined);
    setCounts(undefined);
    setOpen(false);
    setActiveIndex(-1);
    setHoveredIndex(-1);
  }

  const closePopup = useCallback(() => {
    setOpen(false);
    setActiveIndex(-1);
    setHoveredIndex(-1);
  }, []);

  const runSearch = useCallback(
    (
      query: string,
      opts: {
        kind?: LexiconMorphemeKind;
        category?: string;
        slot?: string;
        matchCase: boolean;
        wholeWord: boolean;
        limit?: number;
      },
      shouldOpen: boolean,
    ) => {
      if (suppressDropdown?.(query)) {
        asked.current++;
        setReply(undefined);
        closePopup();
        return;
      }
      const mine = ++asked.current;
      void onSearch({
        query,
        ...(opts.kind ? { kind: opts.kind } : {}),
        ...(opts.category ? { category: opts.category } : {}),
        ...(opts.slot ? { slot: opts.slot } : {}),
        ...(opts.matchCase ? { matchCase: true } : {}),
        ...(opts.wholeWord ? { wholeWord: true } : {}),
        limit: opts.limit ?? 50,
      })
        .then((res) => {
          if (mine !== asked.current) return;
          setReply(res);
          if (res.kind === "ok") {
            setCounts(res.outcome.counts);
            if (res.featureAbbreviations) setLoadedAbbrs(res.featureAbbreviations);
          }
          setActiveIndex(-1);
          setHoveredIndex(-1);
          if (shouldOpen) setOpen(true);
        })
        .catch((err: unknown) => {
          if (mine !== asked.current) return;
          const message = err instanceof Error ? err.message : String(err);
          setReply({ kind: "error", message });
          setActiveIndex(-1);
          setHoveredIndex(-1);
          if (shouldOpen) setOpen(true);
        });
    },
    [onSearch, suppressDropdown, closePopup],
  );

  const currentOpts = useMemo(
    () => ({
      ...(effectiveKind ? { kind: effectiveKind } : {}),
      ...(category ? { category } : {}),
      ...(slot ? { slot } : {}),
      matchCase,
      wholeWord,
    }),
    [effectiveKind, category, slot, matchCase, wholeWord],
  );

  const rows = reply?.kind === "ok" ? reply.outcome.rows : [];
  const showPopup =
    !isResetting && open && reply !== undefined && !(suppressDropdown?.(value) ?? false);

  const previewIndex = hoveredIndex >= 0 ? hoveredIndex : activeIndex;
  const previewRow =
    showPopup && previewIndex >= 0 && previewIndex < rows.length ? rows[previewIndex] : undefined;

  const lastSeed = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!seed) {
      lastSeed.current = undefined;
      return;
    }
    const key = JSON.stringify(seed);
    if (lastSeed.current === key) return;
    lastSeed.current = key;
    onChange(seed.query);
    if (!lockedKind) setKind(seed.kind);
    setCategory(seed.category);
    setSlot(seed.slot);
    setMatchCase(seed.matchCase ?? false);
    setWholeWord(seed.wholeWord ?? false);
    setFiltersOpen(true);
    runSearch(
      seed.query,
      {
        ...((lockedKind ?? seed.kind) ? { kind: lockedKind ?? seed.kind } : {}),
        ...(seed.category ? { category: seed.category } : {}),
        ...(seed.slot ? { slot: seed.slot } : {}),
        matchCase: seed.matchCase ?? false,
        wholeWord: seed.wholeWord ?? false,
        ...(seed.limit !== undefined ? { limit: seed.limit } : {}),
      },
      true,
    );
  }, [seed, lockedKind, onChange, runSearch]);

  const prevResetKey = useRef(resetKey);
  useEffect(() => {
    if (prevResetKey.current === resetKey) return;
    prevResetKey.current = resetKey;
    entryCache.current.clear();
  }, [resetKey]);

  const prevDismissKey = useRef(dismissKey);
  useEffect(() => {
    if (prevDismissKey.current === dismissKey) return;
    prevDismissKey.current = dismissKey;
    closePopup();
  }, [dismissKey, closePopup]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: resetKey intentionally re-runs when caches are cleared
  useEffect(() => {
    const entryGuid = previewRow?.entryGuid;
    if (!entryGuid || !onEntryGet) {
      setPreviewEntry(null);
      return;
    }
    const cached = entryCache.current.get(entryGuid);
    if (cached !== undefined) {
      setPreviewEntry(cached ? { entryGuid, entry: cached } : null);
      return;
    }
    let live = true;
    void Promise.resolve(onEntryGet(entryGuid))
      .then((entry) => {
        if (!live) return;
        entryCache.current.set(entryGuid, entry ?? null);
        setPreviewEntry(entry ? { entryGuid, entry } : null);
      })
      .catch(() => {
        if (live) setPreviewEntry(null);
      });
    return () => {
      live = false;
    };
  }, [previewRow?.entryGuid, onEntryGet, resetKey]);

  useEffect(() => {
    if (activeIndex < 0) return;
    const el = document.getElementById(optId(activeIndex));
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
  });

  const handleInputChange = (next: string) => {
    onChange(next);
    const hasFilter = Boolean(effectiveKind || category || slot);
    if (next.trim() === "" && !hasFilter) {
      asked.current++;
      setReply(undefined);
      setOpen(false);
      setActiveIndex(-1);
      return;
    }
    runSearch(next, currentOpts, true);
  };

  const toggleMatchCase = (next: boolean) => {
    setMatchCase(next);
    const nextOpts = { ...currentOpts, matchCase: next };
    if (value.trim() !== "" || effectiveKind || category || slot) {
      runSearch(value, nextOpts, true);
    }
  };

  const toggleWholeWord = (next: boolean) => {
    setWholeWord(next);
    const nextOpts = { ...currentOpts, wholeWord: next };
    if (value.trim() !== "" || effectiveKind || category || slot) {
      runSearch(value, nextOpts, true);
    }
  };

  const updateFilter = (patch: MorphemeFilter) => {
    const nextKind = lockedKind ?? ("kind" in patch ? patch.kind : kind);
    const nextCategory = "category" in patch ? patch.category : category;
    const nextSlot = "slot" in patch ? patch.slot : slot;
    if (!lockedKind && "kind" in patch) setKind(patch.kind);
    if ("category" in patch) setCategory(patch.category);
    if ("slot" in patch) setSlot(patch.slot);
    runSearch(
      value,
      {
        ...(nextKind ? { kind: nextKind } : {}),
        ...(nextCategory ? { category: nextCategory } : {}),
        ...(nextSlot ? { slot: nextSlot } : {}),
        matchCase,
        wholeWord,
      },
      true,
    );
  };

  const pickRow = (row: LexiconSearchRow) => {
    asked.current++;
    setOpen(false);
    setActiveIndex(-1);
    setHoveredIndex(-1);
    setPreviewEntry(null);
    onPick(row);
  };

  const acceptDidYouMean = (suggestion: string) => {
    onChange(suggestion);
    runSearch(suggestion, currentOpts, true);
    inputRef.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (suppressDropdown?.(value)) return;
      e.preventDefault();
      if (!showPopup && reply === undefined) {
        runSearch(value, currentOpts, true);
        return;
      }
      if (!showPopup) {
        setOpen(true);
        setActiveIndex(e.key === "ArrowDown" ? 0 : Math.max(-1, rows.length - 1));
        return;
      }
      const n = rows.length;
      if (n === 0) return;
      const down = e.key === "ArrowDown";
      setActiveIndex((prev) => ((((prev + 1 + (down ? 1 : -1)) % (n + 1)) + n + 1) % (n + 1)) - 1);
    } else if (e.key === "Enter") {
      if (showPopup && activeIndex >= 0 && rows[activeIndex]) {
        e.preventDefault();
        pickRow(rows[activeIndex]);
      } else {
        closePopup();
        onEnter?.();
      }
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      closePopup();
    }
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onFocusOut = (e: FocusEvent) => {
      const next = e.relatedTarget as Node | null;
      if (!el.contains(next) || trailingRef.current?.contains(next)) {
        closePopup();
      }
    };
    el.addEventListener("focusout", onFocusOut);
    return () => el.removeEventListener("focusout", onFocusOut);
  }, [closePopup]);

  const rowKeys = useMemo(
    () =>
      uniqueKeys(
        rows.map(
          (row) => `${row.entryGuid ?? ""}:${row.senseGuid ?? ""}:${row.msaGuid ?? ""}:${row.form}`,
        ),
      ),
    [rows],
  );

  const kindOpts = facetOptions(counts?.kind, effectiveKind);
  const categoryOpts = facetOptions(counts?.category, category);
  const slotOpts = facetOptions(counts?.slot, slot);

  return (
    <div ref={containerRef} className="vern-morpheme-picker">
      <div className="vern-morpheme-input-row">
        <TextField
          ref={inputRef}
          label={label}
          value={value}
          placeholder={placeholder}
          onChange={handleInputChange}
          onKeyDown={onKeyDown}
          role="combobox"
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-expanded={showPopup}
          aria-controls={showPopup ? listId : undefined}
          aria-activedescendant={showPopup && activeIndex >= 0 ? optId(activeIndex) : undefined}
          toggles={[
            {
              icon: "case-sensitive",
              text: "Aa",
              label: "Match Case",
              pressed: matchCase,
              onToggle: toggleMatchCase,
            },
            {
              icon: "whole-word",
              text: "ab",
              label: "Whole Word",
              pressed: wholeWord,
              onToggle: toggleWholeWord,
            },
          ]}
        />
        {collapsibleFilters ? (
          <IconButton
            icon="ellipsis"
            label="Toggle Morpheme Filters"
            pressed={filtersOpen}
            onClick={() => setFiltersOpen((v) => !v)}
          />
        ) : null}
        {trailingAction ? <span ref={trailingRef}>{trailingAction}</span> : null}
      </div>

      {filtersOpen || !collapsibleFilters ? (
        <div className="vern-morpheme-filters">
          {!lockedKind ? (
            <select
              aria-label="Kind"
              className="vern-morpheme-select"
              value={effectiveKind ?? ""}
              onChange={(e) =>
                updateFilter({
                  kind: (e.target.value || undefined) as LexiconMorphemeKind | undefined,
                })
              }
            >
              <option value="">All kinds</option>
              {kindOpts.map(([k, count]) => (
                <option key={k} value={k}>
                  {k} ({count})
                </option>
              ))}
            </select>
          ) : null}
          <select
            aria-label="Category"
            className="vern-morpheme-select"
            value={category ?? ""}
            onChange={(e) => updateFilter({ category: e.target.value || undefined })}
          >
            <option value="">All categories</option>
            {categoryOpts.map(([c, count]) => (
              <option key={c} value={c}>
                {c} ({count})
              </option>
            ))}
          </select>
          <select
            aria-label="Slot"
            className="vern-morpheme-select"
            value={slot ?? ""}
            onChange={(e) => updateFilter({ slot: e.target.value || undefined })}
          >
            <option value="">All slots</option>
            {slotOpts.map(([s, count]) => (
              <option key={s} value={s}>
                {s} ({count})
              </option>
            ))}
          </select>
        </div>
      ) : null}

      {showPopup ? (
        <div className="vern-morpheme-popup">
          {reply.kind === "no-project" ? (
            <Alert>
              No lexicon is loaded, so morphemes cannot be listed. Pick a FieldWorks project, then
              type again.
            </Alert>
          ) : reply.kind === "error" ? (
            <Alert tone="error">{reply.message}</Alert>
          ) : (
            <>
              {reply.outcome.didYouMean !== null ? (
                <button
                  type="button"
                  className="vern-morpheme-didyoumean"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => acceptDidYouMean(reply.outcome.didYouMean as string)}
                >
                  Did you mean <strong>{reply.outcome.didYouMean}</strong>?
                </button>
              ) : null}
              {rows.length === 0 ? (
                <div className="vern-morpheme-empty">
                  No morphemes match.
                  {reply.addedStems ? <p>{ADDED_STEMS_NOTE}</p> : null}
                </div>
              ) : (
                <div id={listId} role="listbox" aria-label={label} className="vern-morpheme-list">
                  {rows.map((row, i) => {
                    const matchedAlloIdx =
                      row.matchedField === "allomorph" && row.allomorphs
                        ? pickMatchedElementIndex(row.allomorphs, row.matchedSpans, value)
                        : -1;
                    const matchedFeatIdx =
                      row.matchedField === "feature" && row.features
                        ? pickMatchedElementIndex(row.features, row.matchedSpans, value)
                        : -1;
                    const showAllos =
                      row.allomorphs &&
                      row.allomorphs.length > 0 &&
                      (row.matchedField === "allomorph" ||
                        row.allomorphs.length > 1 ||
                        row.allomorphs[0] !== row.form);
                    const alloKeys = showAllos && row.allomorphs ? uniqueKeys(row.allomorphs) : [];
                    const featKeys =
                      row.features && row.features.length > 0 ? uniqueKeys(row.features) : [];
                    return (
                      // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useKeyWithClickEvents: combobox input owns focus and keyboard navigation
                      <div
                        key={rowKeys[i]}
                        id={optId(i)}
                        role="option"
                        aria-selected={i === activeIndex}
                        className="vern-morpheme-row"
                        onMouseDown={(e) => e.preventDefault()}
                        onMouseEnter={() => setHoveredIndex(i)}
                        onMouseLeave={() => setHoveredIndex((h) => (h === i ? -1 : h))}
                        onClick={() => pickRow(row)}
                      >
                        <div className="vern-morpheme-main">
                          <span className="vern-morpheme-form">
                            {row.matchedField === "form" ? (
                              <HighlightText text={row.form} spans={row.matchedSpans} />
                            ) : (
                              row.form
                            )}
                          </span>
                          {row.citationForm && row.citationForm !== row.form ? (
                            <span className="vern-morpheme-citation">
                              (
                              {row.matchedField === "citationForm" ? (
                                <HighlightText text={row.citationForm} spans={row.matchedSpans} />
                              ) : (
                                row.citationForm
                              )}
                              )
                            </span>
                          ) : null}
                          {row.gloss ? (
                            <span className="vern-morpheme-gloss">
                              {row.matchedField === "gloss" ? (
                                <HighlightText text={row.gloss} spans={row.matchedSpans} />
                              ) : (
                                row.gloss
                              )}
                            </span>
                          ) : null}
                          <span className="vern-morpheme-badges">
                            <span className="vern-morpheme-kind">{row.kind}</span>
                            {row.category ? <Badge title="Category">{row.category}</Badge> : null}
                            {row.slot ? <Badge title="Slot">{row.slot}</Badge> : null}
                          </span>
                        </div>
                        {showAllos || (row.features && row.features.length > 0) ? (
                          <div className="vern-morpheme-meta">
                            {showAllos && row.allomorphs ? (
                              <span className="vern-morpheme-allos">
                                {row.allomorphs.map((allo, ai) => (
                                  <Fragment key={alloKeys[ai]}>
                                    {ai > 0 ? ", " : null}
                                    {ai === matchedAlloIdx ? (
                                      <HighlightText text={allo} spans={row.matchedSpans} />
                                    ) : (
                                      allo
                                    )}
                                  </Fragment>
                                ))}
                              </span>
                            ) : null}
                            {row.features && row.features.length > 0 ? (
                              <span className="vern-morpheme-features">
                                {row.features.map((feat, fi) => {
                                  const info = resolveFeatureDisplay(feat, effectiveAbbrs);
                                  const title = info.fullForm
                                    ? `${info.raw} — ${info.fullForm}`
                                    : info.isUndefined
                                      ? `${info.raw} (not in standard abbreviations)`
                                      : info.raw;
                                  return (
                                    <span
                                      key={featKeys[fi]}
                                      className={
                                        info.isUndefined
                                          ? "vern-morpheme-feature vern-morpheme-feature-undef"
                                          : "vern-morpheme-feature"
                                      }
                                      title={title}
                                    >
                                      {fi === matchedFeatIdx ? (
                                        <HighlightText text={info.raw} spans={row.matchedSpans} />
                                      ) : (
                                        info.raw
                                      )}
                                      {showFullFeatureNames && info.fullForm ? (
                                        <span className="vern-morpheme-feature-full">
                                          {" "}
                                          ({info.fullForm})
                                        </span>
                                      ) : null}
                                    </span>
                                  );
                                })}
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
              {reply.outcome.totalMatched > rows.length || reply.outcome.stopReason ? (
                <div className="vern-morpheme-footer">
                  Showing {rows.length} of {reply.outcome.totalMatched} matches
                  {reply.outcome.stopReason ? ` (${reply.outcome.stopReason})` : ""}
                </div>
              ) : null}
              {previewRow && previewEntry && previewEntry.entryGuid === previewRow.entryGuid ? (
                <div className="vern-morpheme-preview">
                  <EntryCard
                    entry={previewEntry.entry}
                    ws={entryWs}
                    match={{
                      ...(previewRow.senseGuid ? { senseId: previewRow.senseGuid } : {}),
                      ...(previewRow.msaGuid ? { msaId: previewRow.msaGuid } : {}),
                    }}
                  />
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

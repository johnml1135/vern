import type {
  CanonicalFeature,
  GenerateMorphemeSpan,
  GenerateOutcome,
  GenerateRuleRef,
  GenerateSurface,
  SlotZone,
  TemplateAffix,
  TemplatesOutcome,
} from "@vern/engine";
import { utf8OffsetsToUtf16 } from "@vern/engine/spans";
import type { BuildWordMorpheme } from "./protocol.ts";

export function chipColorVar(chipIndex: number): string {
  return chipIndex < 0 ? "var(--vern-vernacular)" : `var(--vern-chip-${chipIndex % 6})`;
}

export function formatCanonicalFeature(f: CanonicalFeature): string {
  if ("symbolic" in f.value) {
    const vals = f.value.symbolic.map((s) => s.label).join(".");
    return vals ? `${f.feature.label}:${vals}` : f.feature.label;
  }
  if ("complex" in f.value) {
    return f.value.complex.map(formatCanonicalFeature).join(" ");
  }
  return f.feature.label;
}

export interface PredictedSlotGroup {
  key: string;
  name: string;
  zone: SlotZone;
  optional: boolean;
  predictedNext: boolean;
  templateNames: string[];
  affixes: TemplateAffix[];
}

function affixMatchesSlot(
  affix: BuildWordMorpheme,
  slotAffixes: readonly TemplateAffix[],
): boolean {
  return slotAffixes.some(
    (a) =>
      (a.msaGuid && a.msaGuid === affix.msaGuid) || (!a.msaGuid && a.entryGuid === affix.entryGuid),
  );
}

/**
 * Ranks and groups template slots for the `+` affix picker:
 * predicted next slots (continuing a matching template in inner-to-outer order) appear first.
 * Prefix slots are walked inner-to-outer (reverse of surface order) and suffix slots forward,
 * with independent cursors matching `BuildWordController`'s inner-to-outer `affixes` list.
 */
export function predictTemplateSlots(
  templates: TemplatesOutcome | undefined,
  affixes: readonly BuildWordMorpheme[],
): { groups: PredictedSlotGroup[]; missingRequiredSlots: string[] } {
  if (!templates || templates.templates.length === 0) {
    return { groups: [], missingRequiredSlots: [] };
  }

  const byKey = new Map<string, PredictedSlotGroup & { order: number }>();
  const missingRequired = new Set<string>();
  let order = 0;

  for (const tmpl of templates.templates) {
    // Partition into inner-to-outer prefix slots (reversed surface order) and suffix/unspecified slots.
    const prefixSlots = tmpl.slots.filter((s) => s.zone === "prefix").reverse();
    const suffixSlots = tmpl.slots.filter((s) => s.zone !== "prefix");

    let prefixCursor = 0;
    let suffixCursor = 0;
    let matchedAll = true;

    for (const chip of affixes) {
      const tryPrefix = () => {
        for (let i = prefixCursor; i < prefixSlots.length; i++) {
          if (affixMatchesSlot(chip, prefixSlots[i]?.affixes ?? [])) return i;
        }
        return -1;
      };
      const trySuffix = () => {
        for (let i = suffixCursor; i < suffixSlots.length; i++) {
          if (affixMatchesSlot(chip, suffixSlots[i]?.affixes ?? [])) return i;
        }
        return -1;
      };

      if (chip.kind === "prefix") {
        const idx = tryPrefix();
        if (idx >= 0) {
          prefixCursor = idx + 1;
          continue;
        }
      } else {
        const sIdx = trySuffix();
        if (sIdx >= 0) {
          suffixCursor = sIdx + 1;
          continue;
        }
        const pIdx = tryPrefix();
        if (pIdx >= 0) {
          prefixCursor = pIdx + 1;
          continue;
        }
      }
      matchedAll = false;
      break;
    }

    const nextSet = new Set<(typeof tmpl.slots)[number]>();
    if (matchedAll) {
      for (let i = prefixCursor; i < prefixSlots.length; i++) {
        const s = prefixSlots[i];
        if (s) {
          nextSet.add(s);
          if (!s.optional) missingRequired.add(s.name);
        }
      }
      for (let i = suffixCursor; i < suffixSlots.length; i++) {
        const s = suffixSlots[i];
        if (s) {
          nextSet.add(s);
          if (!s.optional) missingRequired.add(s.name);
        }
      }
    }

    for (const slot of tmpl.slots) {
      if (!slot || slot.affixes.length === 0) continue;
      const key = slot.guid ?? slot.name;
      const isNext = nextSet.has(slot);
      const existing = byKey.get(key);
      if (existing) {
        if (isNext) existing.predictedNext = true;
        if (!slot.optional) existing.optional = false;
        if (!existing.templateNames.includes(tmpl.name)) existing.templateNames.push(tmpl.name);
        for (const a of slot.affixes) {
          const dup = existing.affixes.some(
            (x) => x.ruleId === a.ruleId && x.msaGuid === a.msaGuid && x.senseGuid === a.senseGuid,
          );
          if (!dup) existing.affixes.push(a);
        }
      } else {
        byKey.set(key, {
          key,
          name: slot.name,
          zone: slot.zone,
          optional: slot.optional,
          predictedNext: isNext,
          templateNames: [tmpl.name],
          affixes: [...slot.affixes],
          order: order++,
        });
      }
    }
  }

  const groups = [...byKey.values()].sort((a, b) => {
    if (a.predictedNext !== b.predictedNext) return a.predictedNext ? -1 : 1;
    if (a.optional !== b.optional) return a.optional ? 1 : -1;
    return a.order - b.order;
  });

  return {
    groups: groups.map(({ order: _order, ...rest }) => rest),
    missingRequiredSlots: [...missingRequired],
  };
}

export interface SurfaceSpanPiece {
  text: string;
  chipIndex: number | null;
}

export interface SurfaceSpanBreakdown {
  pieces: SurfaceSpanPiece[];
  nullMorphemes: {
    chipIndex: number;
    reason: string | null;
    rule: GenerateRuleRef | null;
  }[];
  unattributed: {
    text: string;
    reason: string;
    rule: GenerateRuleRef | null;
  }[];
}

function mapItemToChipIndex(
  item: number,
  itemToChip: readonly number[] | undefined,
  affixesCount: number,
): number {
  if (itemToChip && item >= 0 && item < itemToChip.length) {
    return itemToChip[item] ?? -1;
  }
  if (item === 0) return -1;
  // Default: host reverses affixes for PanGloss's LIFO trail; reverse back to chip index.
  const idx = affixesCount - item;
  return idx >= 0 && idx < affixesCount ? idx : item - 1;
}

/**
 * Slices a generated surface's NFD text into ordered colour-coded chip pieces from `morphSpans[0]`,
 * preserving null-span reasons and unattributed segments for fallback notes.
 */
export function buildSurfaceSpanBreakdown(
  surface: GenerateSurface,
  itemToChip: readonly number[] | undefined,
  affixesCount: number,
): SurfaceSpanBreakdown | undefined {
  const ms = surface.morphSpans?.[0];
  if (!ms) return undefined;

  const nfd = surface.normalized ?? surface.surface;
  const labeled: { start: number; end: number; chipIndex: number | null }[] = [];
  const nullMorphemes: SurfaceSpanBreakdown["nullMorphemes"] = [];

  for (const m of ms.morphemes as readonly GenerateMorphemeSpan[]) {
    const chipIndex = mapItemToChipIndex(m.item, itemToChip, affixesCount);
    if (m.spans === null) {
      nullMorphemes.push({ chipIndex, reason: m.reason, rule: m.rule });
      continue;
    }
    const rawOffsets = m.spans
      .map((s) => s.offsets)
      .filter((o): o is [number, number] => o !== null)
      .map(([start, end]) => ({ start, end }));
    for (const u16 of utf8OffsetsToUtf16(nfd, rawOffsets)) {
      labeled.push({ start: u16.start, end: u16.end, chipIndex });
    }
  }

  const unattributed: SurfaceSpanBreakdown["unattributed"] = [];
  for (const u of ms.unattributed) {
    let text = "";
    if (u.offsets) {
      const u16 = utf8OffsetsToUtf16(nfd, [{ start: u.offsets[0], end: u.offsets[1] }]);
      text = u16.map((r) => nfd.slice(r.start, r.end)).join("");
      for (const r of u16) labeled.push({ start: r.start, end: r.end, chipIndex: null });
    }
    unattributed.push({ text, reason: u.reason, rule: u.rule });
  }

  labeled.sort((a, b) => a.start - b.start || a.end - b.end);
  const pieces: SurfaceSpanPiece[] = [];
  let cursor = 0;
  for (const seg of labeled) {
    if (seg.start > cursor) {
      pieces.push({ text: nfd.slice(cursor, seg.start), chipIndex: null });
    }
    const lo = Math.max(cursor, seg.start);
    if (seg.end > lo) {
      pieces.push({ text: nfd.slice(lo, seg.end), chipIndex: seg.chipIndex });
      cursor = seg.end;
    }
  }
  if (cursor < nfd.length) {
    pieces.push({ text: nfd.slice(cursor), chipIndex: null });
  }

  return { pieces, nullMorphemes, unattributed };
}

export function explainStopReason(
  outcome: GenerateOutcome | undefined,
  missingRequiredSlots: readonly string[],
): string {
  if (!outcome) return "Select a root to build a word.";
  switch (outcome.stopReason) {
    case "seed_product_exceeds_budget":
      return "Too many allomorph combinations for this word to generate within the work budget.";
    case "work_limit":
      return "Generation stopped at the work-step limit before producing a surface.";
    case "deadline":
      return "Generation timed out before finishing all allomorph combinations.";
    case "trace_limit":
      return "Generation reached the trace step limit.";
    case "seed_limit":
      return "Generation reached the maximum number of seeds.";
    case "memory_limit":
      return "Generation reached the memory limit.";
    case "cancelled":
      return "Generation was cancelled.";
    default:
      break;
  }
  if (outcome.seeds.length === 0) {
    return "No allomorph combinations were found for this root and morpheme selection.";
  }
  if (missingRequiredSlots.length > 0) {
    return `no surface: check the slot order (required slot remaining: ${missingRequiredSlots.join(", ")}).`;
  }
  return "no surface: check the slot order or morphosyntactic compatibility of the selected affixes.";
}

export function buildSearchQuery(
  root: BuildWordMorpheme | undefined,
  affixes: readonly BuildWordMorpheme[],
  surfaceFallback?: string,
): string {
  if (!root) return surfaceFallback ?? "";
  const parts: string[] = [`entry:${root.entryGuid}:${root.msaGuid}`];
  for (const a of affixes) {
    if (a.msaGuid) parts.push(`msa:${a.msaGuid}`);
    else if (a.entryGuid) parts.push(`entry:${a.entryGuid}`);
  }
  return parts.join(" | ");
}

export function formatRuleName(rule: GenerateRuleRef | null | undefined): string {
  if (!rule) return "(unknown rule)";
  return rule.name ?? rule.id ?? rule.guid ?? "(unnamed rule)";
}

import { COST_MODEL_VERSION, DEFAULT_COSTS, KEY_COSTS } from "./costs.ts";
import { keyDistance, keyPosition } from "./grid.ts";
import type { CostTable, KeyboardLayout, LayerName } from "./types.ts";

const round = (n: number) => Math.round(n * 1000) / 1000;
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The NFC grapheme a key types, or undefined when it types nothing a word contains (space, control, several graphemes). */
export function keyGrapheme(typed: string): string | undefined {
  const s = typed.normalize("NFC");
  if (s === "" || /[\p{Cc}\p{Z}\p{Cf}]/u.test(s)) return undefined;
  const parts = [...segmenter.segment(s)];
  return parts.length === 1 ? s : undefined;
}

/**
 * The key PanGloss accepts for a typed grapheme (cost_table.rs `grapheme()`): one grapheme, NFC, equal to its own
 * lowercase. Symbols, apostrophes and tone letters are valid keys; a key still not one grapheme after lowercasing
 * and NFC (a space, several letters) is dropped.
 */
export function tableKey(g: string): string | undefined {
  const k = g.normalize("NFC").toLowerCase().normalize("NFC");
  // PanGloss refuses a key that is a mark with no base (a Tamil vowel sign) and one whose decomposition holds a
  // spacing mark (Tamil au, U+0B94 = U+0B92 + U+0BD7), though the segmenter counts each as one grapheme.
  if (k === "" || k !== k.toLowerCase() || /^\p{M}/u.test(k) || /\p{Mc}/u.test(k.normalize("NFD")))
    return undefined;
  return [...segmenter.segment(k)].length === 1 ? k : undefined;
}

/**
 * The sparse cost table of a layout: neighbours on the same layer cost `subAdjacent` scaled by distance, the same
 * physical key on another layer costs `layerSwitch`, every typeable grapheme gets the cheaper `indelKeyed`, and
 * transposition keeps the default. Where a pair arises twice the cheaper cost wins.
 */
export function buildCostTable(layout: KeyboardLayout): CostTable {
  const sub: Record<string, Record<string, number>> = {};
  const ins: Record<string, number> = {};
  const del: Record<string, number> = {};
  // Keys are normalised here, so `Z` and `z` merge into one entry that keeps the lower cost.
  const put = (intended: string, typed: string, cost: number) => {
    const i = tableKey(intended);
    const t = tableKey(typed);
    if (!i || !t || i === t) return;
    sub[i] ??= {};
    const row = sub[i] as Record<string, number>;
    row[t] = Math.min(row[t] ?? 1, round(cost));
  };
  const keyed = (list: Record<string, number>, typed: string, cost: number) => {
    const k = tableKey(typed);
    if (k) list[k] = Math.min(list[k] ?? cost, cost);
  };

  const keys: { layer: LayerName; iso: string; g: string }[] = [];
  for (const [layer, map] of Object.entries(layout.layers) as [
    LayerName,
    Record<string, string>,
  ][]) {
    for (const [iso, typed] of Object.entries(map)) {
      const g = keyGrapheme(typed);
      if (g && keyPosition(iso)) keys.push({ layer, iso, g });
    }
  }
  for (const { g } of keys) {
    keyed(ins, g, KEY_COSTS.indelKeyed);
    keyed(del, g, KEY_COSTS.indelKeyed);
  }
  for (const a of keys) {
    for (const b of keys) {
      if (a === b || a.g === b.g) continue;
      if (a.layer === b.layer) {
        const d = keyDistance(a.iso, b.iso);
        if (d !== undefined && d > 0 && d <= KEY_COSTS.maxNeighbourDistance)
          put(a.g, b.g, KEY_COSTS.subAdjacent * Math.max(d, 1));
      } else if (a.iso === b.iso) {
        put(a.g, b.g, KEY_COSTS.layerSwitch);
      }
    }
  }
  return {
    schema: "pangloss.costTable",
    schemaVersion: 1,
    // Content-unique id: two different .kmp files with one Keyman id and version never share a table or cache key.
    id: layout.sha256
      ? `${layout.source}#${layout.sha256.slice(0, 12)}`
      : `${layout.source}@${layout.version}`,
    version: `${layout.version}+cost${COST_MODEL_VERSION}`,
    source: layout.source,
    defaultCosts: { ...DEFAULT_COSTS },
    sub,
    ins,
    del,
    trans: {},
  };
}

/**
 * Whether `pangloss --describe` (its JSON) says `suggest` takes a `pangloss.costTable` of version 1:
 * `interfaces.serveOps.suggest.costTable` (PanGloss v0.39.32). Anything else, a missing key included, is no.
 */
export function describeHasCostTable(describe: unknown): boolean {
  const at = (v: unknown, k: string): unknown =>
    typeof v === "object" && v !== null ? (v as Record<string, unknown>)[k] : undefined;
  const t = at(at(at(at(describe, "interfaces"), "serveOps"), "suggest"), "costTable");
  return at(t, "schema") === "pangloss.costTable" && at(t, "schemaVersion") === 1;
}

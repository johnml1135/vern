import { isObj } from "../internal/util.ts";
import type { ServeResult } from "../serve-client.ts";
import type { CostTable, EngineError, KeyboardCostTable, KmxRecovery, Result } from "../types.ts";

const bad = (message: string): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code: "bad_reply", message: `keyboardCostTable: ${message}` },
});

const isStrings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

function mapKmx(raw: Record<string, unknown>): KmxRecovery | string {
  const { keysRecovered, keysNotRecovered, deadkeyRules, contextRules, otherSkippedRules } = raw;
  for (const [k, v] of Object.entries({
    keysRecovered,
    keysNotRecovered,
    deadkeyRules,
    contextRules,
    otherSkippedRules,
  }))
    if (!isCount(v)) return `kmx.${k} must be a count`;
  if (!isStrings(raw.layersRecovered)) return "kmx.layersRecovered must be a list of layers";
  if (!isStrings(raw.layersNotRecovered)) return "kmx.layersNotRecovered must be a list of layers";
  if (!isStrings(raw.notes)) return "kmx.notes must be a list of sentences";
  return {
    keysRecovered: keysRecovered as number,
    keysNotRecovered: keysNotRecovered as number,
    layersRecovered: raw.layersRecovered,
    layersNotRecovered: raw.layersNotRecovered,
    deadkeyRules: deadkeyRules as number,
    contextRules: contextRules as number,
    otherSkippedRules: otherSkippedRules as number,
    notes: raw.notes,
  };
}

const CHOSEN_BY = ["layout", "language", "kmx", "default"] as const;

/**
 * The typed answer of serve op `keyboardCostTable` (PanGloss #1052, v0.44.0). A reply that is missing a field, or has
 * a table that is not a `pangloss.costTable/1`, fails whole: the table goes to `suggest` unchanged, so a wrong one
 * would be sent on.
 */
export function mapKeyboardCostTable(reply: ServeResult): Result<KeyboardCostTable> {
  const { costTable, layout, layoutName, chosenBy, uncertain, kmx } = reply;
  if (
    !isObj(costTable) ||
    costTable.schema !== "pangloss.costTable" ||
    costTable.schemaVersion !== 1
  )
    return bad("costTable must be a pangloss.costTable version 1");
  if (typeof layout !== "string") return bad("layout must be a string");
  if (typeof layoutName !== "string") return bad("layoutName must be a string");
  const by = CHOSEN_BY.find((c) => c === chosenBy);
  if (!by) return bad("chosenBy must be layout, language, kmx or default");
  if (typeof uncertain !== "boolean") return bad("uncertain must be a boolean");
  let recovery: KmxRecovery | undefined;
  if (kmx !== undefined && kmx !== null) {
    if (!isObj(kmx)) return bad("kmx must be an object");
    const r = mapKmx(kmx);
    if (typeof r === "string") return bad(r);
    recovery = r;
  }
  return {
    ok: true,
    value: {
      costTable: costTable as unknown as CostTable,
      layout,
      layoutName,
      chosenBy: by,
      uncertain,
      ...(recovery ? { kmx: recovery } : {}),
    },
  };
}

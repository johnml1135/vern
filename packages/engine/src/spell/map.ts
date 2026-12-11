import { isObj } from "../internal/util.ts";
import type { ServeResult } from "../serve-client.ts";
import type {
  CheckStatus,
  CheckVerdict,
  EngineError,
  Result,
  ScriptFix,
  Suggestion,
  SuggestOutcome,
} from "../types.ts";

// Maps serve `check` and `suggest` replies (PanGloss serve-protocol.md, "Op `check`"; suggest contract v1).

const bad = (op: string, message: string): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code: "bad_reply", message: `${op}: ${message}` },
});

const CHECK_STATUSES: readonly string[] = [
  "accepted",
  "misspelled",
  "incomplete",
  "unknown-language",
  "mixed",
  "skipped",
  "wrong-script",
];

function mapFix(raw: unknown): ScriptFix | undefined {
  if (!isObj(raw) || typeof raw.word !== "string" || raw.word === "") return undefined;
  if (!Array.isArray(raw.changes)) return undefined;
  const changes: ScriptFix["changes"] = [];
  for (const c of raw.changes) {
    if (
      !isObj(c) ||
      typeof c.at !== "number" ||
      typeof c.from !== "string" ||
      typeof c.to !== "string"
    )
      return undefined;
    changes.push({ at: c.at, from: c.from, to: c.to });
  }
  return { word: raw.word, changes };
}

/** The verdicts of a `check` reply, one per asked check. A cancel that stopped the request is the error `cancelled`. */
export function mapCheck(reply: ServeResult, asked: number): Result<CheckVerdict[]> {
  if (reply.stopReason === "cancelled") {
    return { ok: false, error: { code: "cancelled", message: "check cancelled" } };
  }
  const { results } = reply;
  if (!Array.isArray(results) || results.length !== asked)
    return bad("check", `expected ${asked} results`);
  const out: CheckVerdict[] = [];
  for (const raw of results) {
    if (!isObj(raw) || typeof raw.status !== "string" || !CHECK_STATUSES.includes(raw.status))
      return bad("check", "a result lacks a known status");
    // One without a usable fix is still a wrong word, so only that word degrades to `misspelled`.
    const fix = raw.status === "wrong-script" ? mapFix(raw.fix) : undefined;
    const degraded = raw.status === "wrong-script" && !fix;
    out.push({
      status: (degraded ? "misspelled" : raw.status) as CheckStatus,
      ...(fix ? { fix } : {}),
      ...(degraded ? { degraded: "malformed-wrong-script-fix" as const } : {}),
      ...(raw.source === "grammar" || raw.source === "dictionary" || raw.source === "fieldworks"
        ? { source: raw.source }
        : {}),
      ...(typeof raw.language === "string" ? { language: raw.language } : {}),
      ...(typeof raw.form === "string" ? { form: raw.form } : {}),
      ...(Array.isArray(raw.limits)
        ? { limits: raw.limits.filter((l): l is string => typeof l === "string") }
        : {}),
    });
  }
  return { ok: true, value: out };
}

const KINDS = ["case", "diacritic", "edit", "phonetic"] as const;

function mapSuggestion(raw: unknown): Suggestion | undefined {
  if (!isObj(raw) || typeof raw.word !== "string" || raw.word === "") return undefined;
  const kind = KINDS.find((k) => k === raw.kind);
  if (!kind || typeof raw.edits !== "number") return undefined;
  return { word: raw.word, kind, edits: raw.edits };
}

/** The groups of a `suggest` reply, flattened in language order with repeats dropped. */
export function mapSuggest(reply: ServeResult): Result<SuggestOutcome> {
  if (reply.stopReason === "cancelled") {
    return { ok: false, error: { code: "cancelled", message: "suggest cancelled" } };
  }
  const { results } = reply;
  if (!Array.isArray(results)) return bad("suggest", "no results array");
  const suggestions: Suggestion[] = [];
  const seen = new Set<string>();
  const statuses: string[] = [];
  let complete = true;
  let stopReason: string | undefined;
  // `screen` and `maxEditsApplied` are top-level fields of the reply, not of a group (serve-protocol.md).
  const screen =
    reply.screen === "used" || reply.screen === "unavailable" || reply.screen === "refused"
      ? reply.screen
      : undefined;
  const maxEditsApplied =
    typeof reply.maxEditsApplied === "number" ? reply.maxEditsApplied : undefined;
  let acceptedBy: "fieldworks" | undefined;
  for (const g of results) {
    if (!isObj(g) || typeof g.status !== "string") return bad("suggest", "a group lacks a status");
    statuses.push(g.status);
    if (g.status === "accepted" && g.source === "fieldworks") acceptedBy = "fieldworks";
    if (g.complete === false) {
      complete = false;
      if (typeof g.stopReason === "string") stopReason ??= g.stopReason;
    }
    if (g.suggestions === undefined) continue;
    if (!Array.isArray(g.suggestions)) return bad("suggest", "suggestions is not an array");
    for (const raw of g.suggestions) {
      const s = mapSuggestion(raw);
      if (!s) return bad("suggest", "a suggestion lacks word, kind or edits");
      if (seen.has(s.word)) continue;
      seen.add(s.word);
      suggestions.push(s);
    }
  }
  const status: SuggestOutcome["status"] =
    suggestions.length > 0
      ? "suggestions"
      : statuses.includes("accepted")
        ? "accepted"
        : statuses.includes("none") || statuses.includes("suggestions")
          ? "none"
          : "unknown-language";
  return {
    ok: true,
    value: {
      status,
      suggestions,
      complete,
      ...(stopReason ? { stopReason } : {}),
      ...(screen ? { screen } : {}),
      ...(maxEditsApplied !== undefined ? { maxEditsApplied } : {}),
      ...(status === "accepted" && acceptedBy ? { acceptedBy } : {}),
    },
  };
}

import { isObj } from "../internal/util.ts";
import type { ServeResult } from "../serve-client.ts";
import type {
  CheckReply,
  CheckStatus,
  CheckVerdict,
  CoverageState,
  EngineError,
  ForeignLetter,
  Result,
  ScreenState,
  ScriptChange,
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
  "ignored",
  "misspelled",
  "incomplete",
  "unknown-language",
  "mixed",
  "skipped",
  "wrong-script",
  "other-script",
];

/** The swaps of a `fix` or a suggestion's `changes`; undefined when one lacks a field the protocol always sends. */
function mapChanges(raw: unknown): ScriptChange[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const changes: ScriptChange[] = [];
  for (const c of raw) {
    if (
      !isObj(c) ||
      typeof c.at !== "number" ||
      typeof c.from !== "string" ||
      typeof c.to !== "string" ||
      typeof c.fromScript !== "string" ||
      typeof c.toScript !== "string"
    )
      return undefined;
    changes.push({
      at: c.at,
      from: c.from,
      to: c.to,
      fromScript: c.fromScript,
      toScript: c.toScript,
    });
  }
  return changes;
}

function mapFix(raw: unknown): ScriptFix | undefined {
  if (!isObj(raw) || typeof raw.word !== "string" || raw.word === "") return undefined;
  const changes = mapChanges(raw.changes);
  return changes && changes.length > 0 ? { word: raw.word, changes } : undefined;
}

/** `foreignLetters` is absent when empty; a malformed entry is left out, since the word is still rejected without it. */
function mapForeign(raw: unknown): ForeignLetter[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((l): ForeignLetter[] =>
    isObj(l) &&
    typeof l.at === "number" &&
    typeof l.letter === "string" &&
    typeof l.script === "string"
      ? [{ at: l.at, letter: l.letter, script: l.script }]
      : [],
  );
}

/** The verdicts of a `check` reply, one per asked check, with its `inputsStamp` when present. A cancel that stopped the request is the error `cancelled`. */
export function mapCheckReply(reply: ServeResult, asked: number): Result<CheckReply> {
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
    const foreign = mapForeign(raw.foreignLetters);
    out.push({
      // `ignored` (a person's word list) and `other-script` (v0.44.0) keep their own status: neither is `accepted`.
      status: (degraded ? "misspelled" : raw.status) as CheckStatus,
      ...(fix ? { fix } : {}),
      ...(foreign.length > 0 ? { foreignLetters: foreign } : {}),
      ...(degraded ? { degraded: "malformed-wrong-script-fix" as const } : {}),
      ...(raw.source === "grammar" ||
      raw.source === "dictionary" ||
      raw.source === "fieldworks" ||
      raw.source === "wordlist"
        ? { source: raw.source }
        : {}),
      ...(typeof raw.language === "string" ? { language: raw.language } : {}),
      ...(typeof raw.form === "string" ? { form: raw.form } : {}),
      ...(Array.isArray(raw.limits)
        ? { limits: raw.limits.filter((l): l is string => typeof l === "string") }
        : {}),
    });
  }
  return {
    ok: true,
    value: {
      verdicts: out,
      ...(typeof reply.inputsStamp === "string" ? { inputsStamp: reply.inputsStamp } : {}),
    },
  };
}

/** The verdicts of a `check` reply, one per asked check. A cancel that stopped the request is the error `cancelled`. */
export function mapCheck(reply: ServeResult, asked: number): Result<CheckVerdict[]> {
  const r = mapCheckReply(reply, asked);
  return r.ok ? { ok: true, value: r.value.verdicts } : r;
}

const SCREEN_STATES: readonly string[] = [
  "used",
  "building",
  "absent",
  "refused",
  "rootsSupplied",
  "failed",
];

const KINDS = ["script", "case", "diacritic", "edit", "phonetic"] as const;

function mapSuggestion(raw: unknown): Suggestion | undefined {
  if (!isObj(raw) || typeof raw.word !== "string" || raw.word === "") return undefined;
  const kind = KINDS.find((k) => k === raw.kind);
  if (!kind || typeof raw.edits !== "number") return undefined;
  const changes = raw.changes === undefined ? [] : mapChanges(raw.changes);
  if (!changes) return undefined;
  return { word: raw.word, kind, edits: raw.edits, ...(changes.length > 0 ? { changes } : {}) };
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
    typeof reply.screen === "string" && SCREEN_STATES.some((x) => x === reply.screen)
      ? (reply.screen as ScreenState)
      : undefined;
  const maxEditsApplied =
    typeof reply.maxEditsApplied === "number" ? reply.maxEditsApplied : undefined;
  const documentCoverage: CoverageState | undefined =
    reply.documentCoverage === "complete" || reply.documentCoverage === "partial"
      ? reply.documentCoverage
      : undefined;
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
      ...(documentCoverage !== undefined ? { documentCoverage } : {}),
    },
  };
}

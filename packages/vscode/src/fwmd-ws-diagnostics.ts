// Pure, vscode-free detector for writing-system near misses in FWMD documents (#568).
// Delegates all tag matching and document parsing to `@vern/extract` (FWMD's own
// `matchWritingSystem` and `readFwmdDiagnosticsSteps`), never copying FWMD's rules.

import {
  type BlockAt,
  type BlockOutline,
  type DocContext,
  holdsGloss,
  matchWritingSystem,
  rangeText,
  readFwmdDiagnosticsSteps,
  scanBlocks,
  stringSource,
  type TextSource,
} from "@vern/extract";

/** Diagnostic code for a tag that just misses a Vern-supplied writing system. */
export const FWMD_WS_NEAR_MISS_CODE = "vern.fwmd.ws.near-miss";

/** Cap matching `features/search.ts` so a pathological file cannot flood Problems. */
export const MAX_NEAR_MISSES_PER_FILE = 50;

/** A single near-miss diagnostic using 0-based line and UTF-16 column coordinates. */
export interface FwmdWsNearMiss {
  readonly code: typeof FWMD_WS_NEAR_MISS_CODE;
  readonly severity: "warning";
  readonly message: string;
  readonly line: number;
  readonly startColumn: number;
  readonly endColumn: number;
}

const UNDECLARED_RE = /^writing system (\S+) is not in writing-systems(?: |$)/;
const FM_OPEN_RE = /^---[ \t]*$/;
const FM_CLOSE_RE = /^(?:---|\.\.\.)[ \t]*$/;
const FM_TAG_LINE_RE =
  /^[ \t]*(vernacular|analysis)[ \t]*:[ \t]*(['"]?)([^'"#\s]+)\2[ \t]*(?:#.*)?$/;

function runSync<T>(steps: Generator<void, T>): T {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/**
 * Keys of `writing-systems:` in front matter whose values are objects, keeping original casing.
 * Matches FWMD's `wsEntries`, which ignores scalar/null entries.
 */
export function frontMatterWsIdsOf(context: DocContext): string[] {
  const ws = context["writing-systems"];
  if (!ws || typeof ws !== "object") return [];
  return Object.entries(ws)
    .filter(([, v]) => v !== null && typeof v === "object")
    .map(([k]) => k);
}

/**
 * Builds the warning message for `tag` if it misses Vern-supplied writing systems without being
 * matched by front matter or already covered by front matter's own near-miss list.
 */
export function nearMissMessage(
  tag: string,
  frontMatterWsIds: readonly string[],
  vernIds: readonly string[],
  where?: "vernacular" | "analysis",
): string | undefined {
  if (vernIds.length === 0) return undefined;
  const fmMatch = matchWritingSystem(tag, frontMatterWsIds);
  // Front matter already supplies a writing system (exact, implied-script, or region-ignored).
  if (fmMatch.id !== undefined) return undefined;
  const vernMatch = matchWritingSystem(tag, vernIds);
  if (vernMatch.id !== undefined || vernMatch.nearMisses.length === 0) return undefined;
  const fmLower = new Set(frontMatterWsIds.map((id) => id.toLowerCase()));
  // Exclude ids FWMD's own checker already lists as near misses from front matter.
  const vernOnly = vernMatch.nearMisses.filter((id) => !fmLower.has(id.toLowerCase()));
  if (vernOnly.length === 0) return undefined;
  const inKey = where ? ` in ${where}:` : "";
  return `writing system ${tag}${inKey} is not in the project's writing systems (not used for it: ${vernOnly.join(", ")})`;
}

/** Locates `key: tag` inside YAML front matter, returning 0-based line/column coordinates. */
function findFrontMatterTagRange(
  headText: string,
  key: "vernacular" | "analysis",
  tag: string,
): { line: number; startColumn: number; endColumn: number } {
  const lines = headText.split(/\r\n?|\n/);
  if (lines.length === 0) return { line: 0, startColumn: 0, endColumn: 0 };
  const first = lines[0]?.startsWith("\uFEFF") ? lines[0].slice(1) : (lines[0] ?? "");
  if (!FM_OPEN_RE.test(first)) return { line: 0, startColumn: 0, endColumn: 0 };
  let keyFallback: { line: number; startColumn: number; endColumn: number } | undefined;
  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i] ?? "";
    if (FM_CLOSE_RE.test(raw)) break;
    const m = FM_TAG_LINE_RE.exec(raw);
    if (!m || m[1] !== key) continue;
    const val = m[3] as string;
    if (val === tag) {
      const colon = raw.indexOf(":");
      const startColumn = raw.indexOf(val, colon + 1);
      return { line: i, startColumn, endColumn: startColumn + val.length };
    }
    const keyStart = raw.indexOf(key);
    keyFallback ??= { line: i, startColumn: keyStart, endColumn: keyStart + key.length };
  }
  return keyFallback ?? { line: 0, startColumn: 0, endColumn: 0 };
}

/** Checks front-matter `vernacular:` and `analysis:` once each rather than per inherited span. */
export function frontMatterNearMisses(
  headText: string,
  context: DocContext,
  vernIds: readonly string[],
): FwmdWsNearMiss[] {
  if (vernIds.length === 0 || !context.fwmd) return [];
  const fmWsIds = frontMatterWsIdsOf(context);
  const out: FwmdWsNearMiss[] = [];
  for (const key of ["vernacular", "analysis"] as const) {
    const tag = context[key];
    if (!tag) continue;
    const message = nearMissMessage(tag, fmWsIds, vernIds, key);
    if (!message) continue;
    const range = findFrontMatterTagRange(headText, key, tag);
    out.push({
      code: FWMD_WS_NEAR_MISS_CODE,
      severity: "warning",
      message,
      ...range,
    });
  }
  return out;
}

/**
 * Checks one FWMD body block (or gloss fence) for explicit writing-system near misses against
 * `vernIds`, keeping FWMD's exact line/column locations and skipping tags matched by front matter.
 */
export function* blockNearMissSteps(
  blockText: string,
  at: BlockAt,
  frontMatterWsIds: readonly string[],
  vernIds: readonly string[],
): Generator<void, FwmdWsNearMiss[]> {
  if (vernIds.length === 0 || !at.context.fwmd) return [];
  // Replace `writing-systems` with Vern's ids so FWMD's checker reports every tag Vern does not match;
  // `nearMissMessage` then checks front matter and filters out non-near-misses and duplicates.
  const syntheticWs: Record<string, Record<string, never>> = Object.create(null);
  for (const id of vernIds) syntheticWs[id] = {};
  const checkContext: DocContext = {
    ...at.context,
    "writing-systems": syntheticWs,
  };
  const diagnostics = yield* readFwmdDiagnosticsSteps(blockText, {
    ...at,
    context: checkContext,
  });
  const out: FwmdWsNearMiss[] = [];
  for (const d of diagnostics) {
    if (d.code !== "fwmd.ws.undeclared") continue;
    const match = UNDECLARED_RE.exec(d.message);
    const tag = match?.[1];
    if (!tag) continue;
    const message = nearMissMessage(tag, frontMatterWsIds, vernIds);
    if (!message) continue;
    const startColumn = Math.max(0, (d.column ?? 1) - 1);
    const endColumn = Math.max(startColumn, (d.endColumn ?? d.column ?? 1) - 1);
    out.push({
      code: FWMD_WS_NEAR_MISS_CODE,
      severity: "warning",
      message,
      line: Math.max(0, d.line - 1),
      startColumn,
      endColumn,
    });
  }
  return out;
}

/**
 * Cooperatively finds writing-system near misses across an FWMD document's outline.
 * Returns `undefined` if `signal` aborts before finishing.
 */
export function* fwmdNearMissesSteps(
  source: TextSource,
  outline: BlockOutline,
  headText: string,
  vernIds: readonly string[],
  signal?: AbortSignal,
): Generator<void, FwmdWsNearMiss[] | undefined> {
  if (signal?.aborted) return undefined;
  const context = outline.context;
  if (vernIds.length === 0 || !context?.fwmd) return [];
  const out: FwmdWsNearMiss[] = frontMatterNearMisses(headText, context, vernIds).slice(
    0,
    MAX_NEAR_MISSES_PER_FILE,
  );
  if (out.length >= MAX_NEAR_MISSES_PER_FILE) return out;
  const fmWsIds = frontMatterWsIdsOf(context);
  for (const block of outline.blocks) {
    if (signal?.aborted) return undefined;
    if (out.length >= MAX_NEAR_MISSES_PER_FILE) break;
    if (block.oversize !== undefined) continue;
    if (block.shape === "front-matter" || block.shape === "html") continue;
    const startLine = source.lineAt(block.start);
    if (block.shape === "fence" && !holdsGloss(source.text(startLine, startLine + 1))) continue;
    const blockText = rangeText(source, block.start, block.end);
    const found = yield* blockNearMissSteps(
      blockText,
      {
        context,
        offset: block.start,
        divs: block.openDivs,
        definitions: block.definitions,
        ...(block.inside ? { inside: block.inside } : {}),
        line: startLine + 1,
      },
      fmWsIds,
      vernIds,
    );
    for (const item of found) {
      if (out.length >= MAX_NEAR_MISSES_PER_FILE) break;
      out.push(item);
    }
    yield;
  }
  return out;
}

/** Synchronous convenience wrapper for unit tests and non-editor callers. */
export function fwmdNearMisses(text: string, vernIds: readonly string[]): FwmdWsNearMiss[] {
  if (vernIds.length === 0) return [];
  const source = stringSource(text);
  const outline = runSync(scanBlocks(source, { kind: "fwmd" }));
  if (!outline) return [];
  const headText = outline.frontMatterEnd > 0 ? text.slice(0, outline.frontMatterEnd) : "";
  return runSync(fwmdNearMissesSteps(source, outline, headText, vernIds)) ?? [];
}

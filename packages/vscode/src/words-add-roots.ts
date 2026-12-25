// Add Root for several words at once (vern#541): one save per stem, each handed to PanGloss, and what it made of each.
// PanGloss decides what a stem is and whether it can use it; nothing here checks or changes a word.
import {
  type AcceptTarget,
  type ClassSignature,
  inactiveReason,
  type LexiconDocument,
  normalizeDocument,
  type Result,
  readRoots,
  refusalNotice,
  rootsRevision,
  writeRoots,
} from "@vern/engine";
import { type Saved, saveNotice } from "./added-stems.ts";
import { plural } from "./format.ts";
import { samePath } from "./spell-ignore.ts";
import type { WordRow } from "./words-controller.ts";
import { rowFlags } from "./words-why.ts";

export interface Refusal {
  word: string;
  reason: string;
  /**
   * `unusable`: saved, and PanGloss refused it. `unasked`: saved, and PanGloss gave no answer about it. `not-added`:
   * not written. `failed`: the save threw, so whether it was written is not known.
   */
  kind: "unusable" | "unasked" | "not-added" | "failed";
}

export type AddStopReason = "cancelled" | "project-switched" | "project-closed";

export interface AddEachOptions {
  onWord?: (done: number) => void;
  /** Checked before each word; returning a reason stops the batch cleanly and records the remaining words. */
  shouldStop?: () => AddStopReason | undefined;
}

export interface AddManyOutcome {
  added: string[];
  /** Entry ids written by this batch (including refused-by-PanGloss saves), for Undo (#572). */
  addedIds: string[];
  alreadyThere: string[];
  refused: Refusal[];
  /** What else the saves had to say (the roots file's fingerprint), each once. */
  notes: string[];
  /** Set when the batch stopped before finishing all words (#572). */
  stopped?: { reason: AddStopReason; remaining: string[] };
}

/** Whether `vern.addRoot` should ask for an optional gloss: yes when called interactively or from Words view without a preset gloss/classId (#571). */
export function shouldPromptGloss(
  arg: { gloss?: string | undefined; classId?: string | undefined } | undefined,
): boolean {
  return !arg || (arg.gloss === undefined && arg.classId === undefined);
}

/** Why a running batch must stop before the next word, or undefined to continue (#572). */
export function stopReason(
  cancelled: boolean,
  startedProject: string,
  currentProject: string | undefined,
  normalize: (p: string) => string = samePath,
): AddStopReason | undefined {
  if (cancelled) return "cancelled";
  if (currentProject === undefined) return "project-closed";
  if (normalize(currentProject) !== normalize(startedProject)) return "project-switched";
  return undefined;
}

/** PanGloss's answers that are about what it was sent; any other error means it was not heard from. */
const REFUSALS = new Set([
  "bad_request",
  "lexicon_invalid",
  "lexicon_schema_unsupported",
  "lexicon_grammar_mismatch",
  "lexicon_unavailable",
  "unsupported_op",
]);

/** Saves each word in turn as a root of `cls`; a word that fails is recorded with its reason and the rest go on. */
export async function addEach(
  words: readonly string[],
  cls: ClassSignature,
  save: (item: { stem: string; gloss: string; class: ClassSignature }) => Promise<Result<Saved>>,
  opts?: AddEachOptions,
): Promise<AddManyOutcome> {
  const out: AddManyOutcome = {
    added: [],
    addedIds: [],
    alreadyThere: [],
    refused: [],
    notes: [],
  };
  for (const [i, word] of words.entries()) {
    const stop = opts?.shouldStop?.();
    if (stop) {
      out.stopped = { reason: stop, remaining: words.slice(i) };
      break;
    }
    opts?.onWord?.(i);
    try {
      const r = await save({ stem: word, gloss: "", class: cls });
      if (!r.ok) {
        out.refused.push({ word, reason: r.error.message, kind: "not-added" });
        continue;
      }
      const { written, applied, fingerprint } = r.value;
      const writtenEntry = written.added[0];
      if (writtenEntry && !out.addedIds.includes(writtenEntry.id)) {
        out.addedIds.push(writtenEntry.id);
      }
      if (!applied.ok) {
        out.refused.push(
          REFUSALS.has(applied.error.code)
            ? { word, reason: refusalNotice(applied.error), kind: "unusable" }
            : { word, reason: applied.error.message, kind: "unasked" },
        );
        continue;
      }
      const entry = writtenEntry ?? entryOf(written.document, word, cls);
      const why = entry && inactiveReason(applied.value, entry.id);
      if (why) out.refused.push({ word, reason: why, kind: "unusable" });
      else (written.added.length > 0 ? out.added : out.alreadyThere).push(word);
      // The inactive stems are reported per word above; only the fingerprint part of the notice is left.
      const note = saveNotice(
        { ok: true, value: { ...applied.value, inactiveEntries: [] } },
        fingerprint,
      );
      if (note && !out.notes.includes(note)) out.notes.push(note);
    } catch (e) {
      // One word must not cost the others their summary and the recheck.
      out.refused.push({
        word,
        reason: e instanceof Error ? e.message : String(e),
        kind: "failed",
      });
    }
  }
  return out;
}

export interface RemovedRoots {
  document: LexiconDocument;
  removed: string[];
  /** Entry ids that were no longer in the file (e.g. already removed by hand). */
  missing: string[];
  path: string;
}

/**
 * Removes entries matching the exact ids from `.pangloss/roots.<lang>.json` in one write (#572),
 * guarded by the revision read so concurrent edits are refused rather than overwritten.
 */
export function removeRootsById(
  target: AcceptTarget,
  ids: readonly string[],
): Result<RemovedRoots> {
  const revision = rootsRevision(target.workspaceDir, target.lang);
  if (!revision.ok) return revision;
  const read = readRoots(target.workspaceDir, target.lang);
  if (!read.ok) return read;
  if (!read.value) {
    return {
      ok: false,
      error: { code: "no_roots", message: "the roots file does not exist" },
    };
  }
  if (ids.length === 0) {
    return { ok: true, value: { document: read.value, removed: [], missing: [], path: "" } };
  }
  const idSet = new Set(ids);
  const removed = read.value.entries.filter((e) => idSet.has(e.id)).map((e) => e.id);
  const removedSet = new Set(removed);
  const missing = ids.filter((id) => !removedSet.has(id));
  const nextDoc = normalizeDocument({
    ...read.value,
    entries: read.value.entries.filter((e) => !idSet.has(e.id)),
  });
  if (removed.length === 0) {
    return { ok: true, value: { document: nextDoc, removed: [], missing, path: "" } };
  }
  const written = writeRoots(target.workspaceDir, target.lang, nextDoc, {
    expectedRevision: revision.value,
    ...(target.projectPath ? { projectPath: target.projectPath } : {}),
  });
  if (!written.ok) return written;
  return { ok: true, value: { document: nextDoc, removed, missing, path: written.value } };
}

/** Summary shown after clicking Undo on a multi-word Add Root batch (#572). */
export function undoRootsMessage(
  removed: Pick<RemovedRoots, "removed" | "missing">,
  classLabel: string,
  note = "",
): string {
  const head =
    removed.removed.length === 0
      ? `Vern: none of those ${classLabel} roots are still in the roots file; nothing changed.`
      : `Vern: undid ${plural(removed.removed.length, "added root")} (class ${classLabel}).`;
  const missing =
    removed.missing.length > 0
      ? ` ${plural(removed.missing.length, "entry", "entries")} had already been removed.`
      : "";
  return `${head}${missing}${note}`;
}

/** Result of running Undo on a batch of added roots (#572). */
export interface UndoBatchResult {
  message: string;
  warn: boolean;
}

export interface UndoBatchDeps {
  currentProject(): string | undefined;
  engineFor(
    project: string,
  ): Promise<Result<{ lexicon(doc: LexiconDocument): Promise<Result<unknown>> }>>;
  lexiconTaken(project: string): void;
  accepted(): Promise<void>;
  normalize?(p: string): string;
}

/**
 * Removes the exact ids of a batch from its captured `target` and re-syncs PanGloss only while
 * `startedProject` remains the active project — re-checked after every await (#572).
 */
export async function executeUndoBatch(
  startedProject: string,
  target: AcceptTarget,
  addedIds: readonly string[],
  classLabel: string,
  deps: UndoBatchDeps,
): Promise<UndoBatchResult> {
  const norm = deps.normalize ?? samePath;
  const stillSame = () => {
    const current = deps.currentProject();
    return current !== undefined && norm(current) === norm(startedProject);
  };
  let removed: Result<RemovedRoots>;
  try {
    removed = removeRootsById(target, addedIds);
  } catch (e) {
    return {
      message: `Vern: could not undo added roots: ${e instanceof Error ? e.message : String(e)}`,
      warn: true,
    };
  }
  if (!removed.ok) {
    return {
      message: `Vern: could not undo added roots: ${removed.error.message}`,
      warn: true,
    };
  }
  let syncedNote = "";
  if (removed.value.removed.length > 0) {
    if (!stillSame()) {
      syncedNote = " PanGloss will read the updated roots file when that project is opened.";
    } else {
      try {
        const engine = await deps.engineFor(startedProject);
        if (!stillSame()) {
          syncedNote = " PanGloss will read the updated roots file when that project is opened.";
        } else if (!engine.ok) {
          syncedNote = ` PanGloss could not be updated: ${engine.error.message}`;
          await deps.accepted();
        } else {
          const applied = await engine.value.lexicon(removed.value.document);
          if (!stillSame()) {
            syncedNote = " PanGloss will read the updated roots file when that project is opened.";
          } else {
            if (applied.ok) deps.lexiconTaken(startedProject);
            else syncedNote = ` PanGloss could not be updated: ${applied.error.message}`;
            await deps.accepted();
          }
        }
      } catch (e) {
        syncedNote = ` PanGloss could not be updated: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
  }
  const message = undoRootsMessage(removed.value, classLabel, syncedNote);
  return { message, warn: removed.value.missing.length > 0 || syncedNote !== "" };
}

/** The 0-based line of the first newly added entry id in a serialized roots file, or 0 if not found (#571). */
export function lineOfFirstAddedEntry(text: string, ids: readonly string[]): number {
  if (ids.length === 0) return 0;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (ids.some((id) => line.includes(`"id": "${id}"`))) return i;
  }
  return 0;
}

/** The entry of the roots file for a word and class, as `acceptRoots` matches them. */
export function entryOf(
  doc: Saved["written"]["document"],
  word: string,
  cls: ClassSignature,
): Saved["written"]["document"]["entries"][number] | undefined {
  const stem = word.trim().normalize("NFC");
  return doc.entries.find((e) => e.stem.normalize("NFC") === stem && e.signatures.includes(cls.id));
}

const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

const HEAD: Record<Refusal["kind"], string> = {
  unusable: "Saved, but PanGloss cannot use",
  unasked: "Saved, but PanGloss could not be asked (it reads the roots at its next start)",
  "not-added": "Not added",
  failed: "Failed (look in the roots file)",
};

/** Longer than this and the notification cuts the message off. */
const LONG_MESSAGE = 300;

/** Puts the output channel's name early in a long message, where the notification still shows it. */
function withChannel(head: string, rest: readonly string[]): string {
  const whole = [head, ...rest].join(" ");
  return whole.length <= LONG_MESSAGE
    ? whole
    : [head, 'The whole list is in the "Vern Roots" output.', ...rest].join(" ");
}

/** Words refused for one reason are listed together, so a shared cause is said once. */
function refusalLines(refused: readonly Refusal[]): string[] {
  return (Object.keys(HEAD) as Refusal["kind"][]).flatMap((kind) => {
    const byReason = new Map<string, string[]>();
    for (const r of refused.filter((x) => x.kind === kind))
      byReason.set(r.reason, [...(byReason.get(r.reason) ?? []), r.word]);
    return [...byReason].map(([reason, words]) =>
      sentence(`${HEAD[kind]}: ${words.join(", ")}: ${reason}`),
    );
  });
}

const STOP_TEXT: Record<AddStopReason, string> = {
  cancelled: "Stopped (cancelled)",
  "project-switched": "Stopped because the active project was switched",
  "project-closed": "Stopped because the active project was closed",
};

/** The one message after a batch: how many were added, whether it stopped early, and every word that was not, with the reason. */
export function addManySummary(o: AddManyOutcome, total: number, classLabel: string): string {
  const stoppedLine = o.stopped
    ? [
        `${STOP_TEXT[o.stopped.reason]}; ${plural(o.stopped.remaining.length, "word")} ${o.stopped.remaining.length === 1 ? "was" : "were"} not added: ${o.stopped.remaining.join(", ")}.`,
      ]
    : [];
  return withChannel(
    `Vern: added ${o.added.length} of ${plural(total, "word")} as roots, class ${classLabel}.`,
    [
      ...stoppedLine,
      ...(o.alreadyThere.length > 0 ? [`Already there: ${o.alreadyThere.join(", ")}.`] : []),
      ...refusalLines(o.refused),
      ...o.notes,
    ],
  );
}

/** The message after Add Root on one word: what was saved and what PanGloss answered. */
export function addOneMessage(
  o: AddManyOutcome,
  stem: string,
  classLabel: string,
  path: string,
): string {
  const refused = o.refused[0];
  let head: string;
  if (refused?.kind === "unusable")
    head = `Vern: saved "${stem}" to ${path}, but PanGloss cannot use it: ${sentence(refused.reason)}`;
  else if (refused?.kind === "unasked")
    head = `Vern: saved "${stem}" to ${path}, but PanGloss could not be asked (${refused.reason.replace(/[.\s]+$/, "")}); it reads the roots at its next start.`;
  else if (refused?.kind === "failed")
    head = `Vern: adding "${stem}" failed, and it may or may not be in the roots file: ${sentence(refused.reason)}`;
  else if (refused) head = `Vern: "${stem}" was not added: ${sentence(refused.reason)}`;
  else if (o.alreadyThere.length > 0)
    head = `Vern: "${stem}" was already added as ${classLabel}; nothing changed.`;
  else head = `Vern: saved "${stem}" to ${path} as ${classLabel}; PanGloss takes it.`;
  return [head, ...o.notes].join(" ");
}

/** A selected row of the Words view, as much of it as the choice of rows needs. */
export interface SelectedRow {
  kind: string;
  project?: string | undefined;
  group?: unknown;
  row?: unknown;
}

export interface UnknownRow {
  word: string;
  project: string;
}

/** The selected rows Add Root works on (those whose menu offers it), and how many others were selected. */
export function unknownRows(nodes: readonly SelectedRow[]): {
  rows: UnknownRow[];
  leftOut: number;
} {
  const rows = nodes.flatMap((n): UnknownRow[] => {
    if (n.kind !== "word" || !n.project) return [];
    const row = n.row as WordRow;
    return rowFlags(n.project, n.group as string, row.verdict).includes("vern.unknownWord")
      ? [{ word: row.word, project: n.project }]
      : [];
  });
  return { rows, leftOut: nodes.length - rows.length };
}

/** The words of the chosen project, each once, and how many rows belong to another project. */
export function wordsOfProject(
  rows: readonly UnknownRow[],
  isChosen: (project: string) => boolean,
): { words: string[]; elsewhere: number } {
  const here = rows.filter((r) => isChosen(r.project));
  return { words: [...new Set(here.map((r) => r.word))], elsewhere: rows.length - here.length };
}

/** What of the selection is left out, said before anything is written. */
export function leftOutNotes(elsewhere: number, leftOut: number): string[] {
  return [
    ...(elsewhere > 0 ? [`${plural(elsewhere, "word")} of another project left out`] : []),
    ...(leftOut > 0 ? [`${plural(leftOut, "selected row")} not an unknown word, left out`] : []),
  ];
}

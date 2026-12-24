import {
  type Accepted,
  type AcceptItem,
  type AcceptTarget,
  acceptRoots,
  type ClassChoice,
  classPickerFromCatalog,
  classPickerFromIndex,
  inactiveNotice,
  type LexiconDocument,
  type LexiconReport,
  type PanGlossEngine,
  type Result,
  recordFingerprint,
  refusalNotice,
  type WordAnalysis,
} from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import type { AddedStem, PanelState } from "@vern/ui/host";

/** What writing Added stems needs from the host; no `vscode` in it. */
export interface StemStoreDeps {
  /** The workspace folder the roots file lives in. */
  workspaceFolder(): string | undefined;
  nameOf(project: string): string;
  indexOf(project: string): ProjectIndex | undefined;
  /** The FieldWorks project the cached copy came from, for the write guard. */
  sourceOf(project: string): string | undefined;
  engineFor(project: string): Promise<Result<PanGlossEngine>>;
}

/** Said when a stem is added with no folder open: what is missing and the way forward, in a Writer's words. */
export const OPEN_A_FOLDER_FOR_WORDS =
  "Vern keeps the words you add in a folder, and this file was opened on its own. Open the folder that holds it (File > Open Folder), then add the word again.";

/** The project's default vernacular tag: the roots file is `roots.<lang>.json`. */
export function vernacularOf(ix: ProjectIndex | undefined): string | undefined {
  return ix?.ws().find((w) => w.kind === "vern" && w.isDefault)?.id;
}

/** Where a project's Added stems are written, or why they cannot be. */
export function storeTarget(deps: StemStoreDeps, project: string): Result<AcceptTarget> {
  const folder = deps.workspaceFolder();
  if (!folder)
    return {
      ok: false,
      error: { code: "no_workspace", message: OPEN_A_FOLDER_FOR_WORDS },
    };
  const ix = deps.indexOf(project);
  const lang = vernacularOf(ix);
  if (!ix || !lang)
    return {
      ok: false,
      error: { code: "no_language", message: "the project has no default vernacular language" },
    };
  const gloss = ix.ws().find((w) => w.kind === "analysis" && w.isDefault)?.id ?? "en";
  const source = deps.sourceOf(project);
  return {
    ok: true,
    value: {
      workspaceDir: folder,
      lang,
      ...(source ? { projectPath: source } : {}),
      grammarName: deps.nameOf(project),
      glossLanguage: gloss,
    },
  };
}

/** The project's classes for a picker: its parts of speech, none of them checked against the grammar. */
export function projectClasses(deps: StemStoreDeps, project: string): ClassChoice[] {
  const ix = deps.indexOf(project);
  if (!ix) return [];
  const analysis = ix.ws().find((w) => w.kind === "analysis" && w.isDefault)?.id ?? "en";
  return classPickerFromIndex(ix, analysis);
}

/**
 * What came of recording the grammar's fingerprint in the roots file after PanGloss took the lexicon:
 * `stored` the first time (an empty fingerprint) or `grammar-changed` when the file carried another grammar's, so
 * the roots had been checked against a grammar that is not this one; `current` when it already matched; `failed`
 * when it could not be written (the roots themselves are saved).
 */
export type FingerprintOutcome =
  | { kind: "current" }
  | { kind: "stored" }
  | { kind: "grammar-changed" }
  | { kind: "failed"; message: string };

export interface Saved {
  written: Accepted;
  /** What PanGloss made of the new roots (which stems it cannot use), or why it did not take them; saved either way. */
  applied: Result<LexiconReport>;
  /** Absent when PanGloss did not take the lexicon (no fingerprint to record). */
  fingerprint?: FingerprintOutcome;
}

/**
 * What to tell the person about a save: the stems PanGloss cannot use or the refusal with its reason, and a
 * fingerprint that could not be recorded or that showed the grammar changed since the roots were last saved. A first
 * recording is nothing to say.
 */
export function saveNotice(
  applied: Result<LexiconReport>,
  fingerprint?: FingerprintOutcome,
): string | undefined {
  const lines = [applied.ok ? inactiveNotice(applied.value) : refusalNotice(applied.error)];
  if (fingerprint?.kind === "grammar-changed")
    lines.push(
      "The grammar changed since these roots were last saved; PanGloss checked every root against it again.",
    );
  if (fingerprint?.kind === "failed")
    lines.push(
      `Could not record the grammar's fingerprint in the roots file: ${fingerprint.message}`,
    );
  const text = lines.filter((l): l is string => l !== undefined).join(" ");
  return text === "" ? undefined : text;
}

/**
 * Writes the items as Added stems, hands PanGloss the new lexicon (`lexicon`), then stores the grammar's fingerprint
 * from its answer in the roots file (`recordFingerprint`). A write that fails is the error; a lexicon that did not apply (no
 * engine included) is in `applied`, the roots being saved.
 */
export async function saveStems(
  deps: Pick<StemStoreDeps, "engineFor"> & { store(project: string): Result<AcceptTarget> },
  project: string,
  items: readonly AcceptItem[],
): Promise<Result<Saved>> {
  const target = deps.store(project);
  if (!target.ok) return target;
  const engine = await deps.engineFor(project);
  const written = acceptRoots(target.value, items);
  if (!written.ok) return written;
  // With no engine the roots are saved all the same: that is an answer about the lexicon, not a failed save.
  const applied = engine.ok ? await engine.value.lexicon(written.value.document) : engine;
  if (!applied.ok) return { ok: true, value: { written: written.value, applied } };
  // The roots file carries the grammar's own fingerprint from now on (PanGloss #1129), so a reload is exact. A
  // PanGloss that sends none leaves the file as it is.
  if (!applied.value.grammarFingerprint)
    return {
      ok: true,
      value: { written: written.value, applied, fingerprint: { kind: "current" } },
    };
  const recorded = recordFingerprint(target.value, applied.value.grammarFingerprint);
  const fingerprint: FingerprintOutcome = !recorded.ok
    ? { kind: "failed", message: recorded.error.message }
    : !recorded.value.stored
      ? { kind: "current" }
      : recorded.value.from === ""
        ? { kind: "stored" }
        : { kind: "grammar-changed" };
  return { ok: true, value: { written: written.value, applied, fingerprint } };
}

/** What the roots document says of each Added stem the analysis is built on, by id; a removed one is absent. */
export function addedStemCards(
  a: WordAnalysis,
  doc: LexiconDocument | undefined,
  file: string,
): Record<string, AddedStem> {
  const out: Record<string, AddedStem> = {};
  for (const m of a.analyses.flatMap((x) => x.morphs)) {
    const e = doc?.entries.find((x) => x.id === m.suppliedEntry);
    if (!doc || !e) continue;
    const signatures = doc.signatures.filter((s) => e.signatures.includes(s.id));
    out[e.id] = {
      stem: e.stem,
      gloss: e.gloss,
      classes: classPickerFromCatalog(signatures).map((c) => c.label),
      file,
    };
  }
  return out;
}

/**
 * The panel's part about the Added stems a word is built on. `words` is the roots file when there is one; no `doc`
 * means it cannot be read, which is not the same as a stem removed from it.
 */
export function addedStemState(
  a: WordAnalysis,
  words: { doc: LexiconDocument | undefined; file: string } | undefined,
): Pick<PanelState, "addedStems" | "addedStemsUnreadable"> {
  if (!a.analyses.some((x) => x.morphs.some((m) => m.suppliedEntry))) return {};
  if (words && !words.doc) return { addedStemsUnreadable: words.file };
  return { addedStems: addedStemCards(a, words?.doc, words?.file ?? "") };
}

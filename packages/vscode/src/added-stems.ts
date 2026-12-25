import {
  type Accepted,
  type AcceptItem,
  type AcceptTarget,
  acceptRoots,
  type ClassChoice,
  type ClassSignature,
  classPickerFromCatalog,
  inactiveNotice,
  type LexiconDocument,
  type LexiconReport,
  type PanGlossEngine,
  type Result,
  readRoots,
  recordFingerprint,
  refusalNotice,
  removeRootInFile,
  restoreRootInFile,
  rootsRevision,
  type SuppliedEntry,
  updateRootInFile,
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

export interface MutatedStem {
  entry: SuppliedEntry;
  document: LexiconDocument;
  path: string;
  applied: Result<LexiconReport>;
  fingerprint?: FingerprintOutcome;
}

export interface RemovedStem extends MutatedStem {
  removedSignatures: ClassSignature[];
}

export interface StemEditUi {
  pickClass(
    choices: readonly ClassChoice[],
    currentIds: readonly string[],
  ): Promise<ClassChoice | undefined>;
  askStem(opts: {
    value: string;
    validate(s: string): string | undefined;
  }): Promise<string | undefined>;
  askGloss(opts: { value: string }): Promise<string | undefined>;
}

export type EditStemOutcome =
  | { cancelled: true }
  | { cancelled: false; unchanged: true }
  | { cancelled: false; unchanged: false; saved: MutatedStem };

async function applyAndRecord(
  target: AcceptTarget,
  engine: Result<PanGlossEngine>,
  document: LexiconDocument,
): Promise<{ applied: Result<LexiconReport>; fingerprint?: FingerprintOutcome }> {
  // With no engine the roots are saved all the same: that is an answer about the lexicon, not a failed save.
  const applied = engine.ok ? await engine.value.lexicon(document) : engine;
  if (!applied.ok) return { applied };
  // The roots file carries the grammar's own fingerprint from now on (PanGloss #1129), so a reload is exact. A
  // PanGloss that sends none leaves the file as it is.
  if (!applied.value.grammarFingerprint) return { applied, fingerprint: { kind: "current" } };
  const recorded = recordFingerprint(target, applied.value.grammarFingerprint);
  const fingerprint: FingerprintOutcome = !recorded.ok
    ? { kind: "failed", message: recorded.error.message }
    : !recorded.value.stored
      ? { kind: "current" }
      : recorded.value.from === ""
        ? { kind: "stored" }
        : { kind: "grammar-changed" };
  return { applied, fingerprint };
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

type SaveDeps = Pick<StemStoreDeps, "engineFor"> & { store(project: string): Result<AcceptTarget> };

/**
 * Writes the items as Added stems, hands PanGloss the new lexicon (`lexicon`), then stores the grammar's fingerprint
 * from its answer in the roots file (`recordFingerprint`). A write that fails is the error; a lexicon that did not apply (no
 * engine included) is in `applied`, the roots being saved.
 */
export async function saveStems(
  deps: SaveDeps,
  project: string,
  items: readonly AcceptItem[],
): Promise<Result<Saved>> {
  const target = deps.store(project);
  if (!target.ok) return target;
  const engine = await deps.engineFor(project);
  const written = acceptRoots(target.value, items);
  if (!written.ok) return written;
  const synced = await applyAndRecord(target.value, engine, written.value.document);
  return { ok: true, value: { written: written.value, ...synced } };
}

function recheckTarget(
  deps: SaveDeps,
  project: string,
  expected: Pick<AcceptTarget, "workspaceDir" | "lang" | "projectPath">,
): Result<AcceptTarget> {
  const after = deps.store(project);
  if (!after.ok) {
    return {
      ok: false,
      error: {
        code: "project_closed",
        message: "The project was closed or reloaded before the change could be saved.",
      },
    };
  }
  if (
    after.value.workspaceDir !== expected.workspaceDir ||
    after.value.lang !== expected.lang ||
    after.value.projectPath !== expected.projectPath
  ) {
    return {
      ok: false,
      error: {
        code: "project_closed",
        message: "The project or workspace folder changed before the change could be saved.",
      },
    };
  }
  return after;
}

export interface EditStemOptions {
  expectedRevision?: string;
  expectedTarget?: Pick<AcceptTarget, "workspaceDir" | "lang" | "projectPath">;
}

/** Updates one Added stem in place (keeping its `id`), then hands the new lexicon to PanGloss. */
export async function editStem(
  deps: SaveDeps,
  project: string,
  id: string,
  item: { stem: string; gloss: string; signatures: ClassSignature[] },
  opts: EditStemOptions = {},
): Promise<Result<MutatedStem>> {
  const initial = deps.store(project);
  if (!initial.ok) return initial;
  const expected = opts.expectedTarget ?? initial.value;
  if (
    initial.value.workspaceDir !== expected.workspaceDir ||
    initial.value.lang !== expected.lang ||
    initial.value.projectPath !== expected.projectPath
  ) {
    return {
      ok: false,
      error: {
        code: "project_closed",
        message: "The project or workspace folder changed before the change could be saved.",
      },
    };
  }
  const engine = await deps.engineFor(project);
  const target = recheckTarget(deps, project, expected);
  if (!target.ok) return target;
  const written = updateRootInFile(
    target.value,
    id,
    item,
    opts.expectedRevision !== undefined ? { expectedRevision: opts.expectedRevision } : undefined,
  );
  if (!written.ok) return written;
  const synced = await applyAndRecord(target.value, engine, written.value.document);
  return {
    ok: true,
    value: {
      entry: written.value.entry,
      document: written.value.document,
      path: written.value.path,
      ...synced,
    },
  };
}

/** Removes one Added stem by `id`, then hands the new lexicon to PanGloss. */
export async function removeStem(
  deps: SaveDeps,
  project: string,
  id: string,
): Promise<Result<RemovedStem>> {
  const before = deps.store(project);
  if (!before.ok) return before;
  const engine = await deps.engineFor(project);
  const target = recheckTarget(deps, project, before.value);
  if (!target.ok) return target;
  const written = removeRootInFile(target.value, id);
  if (!written.ok) return written;
  const synced = await applyAndRecord(target.value, engine, written.value.document);
  return {
    ok: true,
    value: {
      entry: written.value.removed,
      removedSignatures: written.value.removedSignatures,
      document: written.value.document,
      path: written.value.path,
      ...synced,
    },
  };
}

/** Restores a previously removed Added stem (preserving its `id` and metadata), then syncs PanGloss. */
export async function restoreStem(
  deps: SaveDeps,
  project: string,
  entry: SuppliedEntry,
  signatures: readonly ClassSignature[],
): Promise<Result<MutatedStem>> {
  const before = deps.store(project);
  if (!before.ok) return before;
  const engine = await deps.engineFor(project);
  const target = recheckTarget(deps, project, before.value);
  if (!target.ok) return target;
  const written = restoreRootInFile(target.value, entry, signatures);
  if (!written.ok) return written;
  const synced = await applyAndRecord(target.value, engine, written.value.document);
  return {
    ok: true,
    value: {
      entry: written.value.entry,
      document: written.value.document,
      path: written.value.path,
      ...synced,
    },
  };
}

/**
 * Runs the Writer-friendly stem edit flow for an existing Added stem: picks word class (current class first),
 * asks for stem and gloss pre-populated with current values, and updates the entry in place on submit.
 * Preserves extra classes on a multi-signature stem and detects external edits made while prompts are open.
 * Cancelling (Escape) at any step leaves the roots file untouched.
 */
export async function runEditStemForm(
  deps: SaveDeps & { read?: typeof readRoots; revision?: typeof rootsRevision },
  project: string,
  id: string,
  ui: StemEditUi,
): Promise<Result<EditStemOutcome>> {
  const target = deps.store(project);
  if (!target.ok) return target;
  const expectedRevision = (deps.revision ?? rootsRevision)(
    target.value.workspaceDir,
    target.value.lang,
  );
  if (!expectedRevision.ok) return expectedRevision;
  const read = (deps.read ?? readRoots)(target.value.workspaceDir, target.value.lang);
  if (!read.ok) return read;
  const entry = read.value?.entries.find((e) => e.id === id);
  if (!read.value || !entry) {
    return {
      ok: false,
      error: {
        code: "not_found",
        message: "This added stem is no longer in the added words file.",
      },
    };
  }
  const currentSigs = read.value.signatures.filter((s) => entry.signatures.includes(s.id));
  let choices: ClassChoice[] = [];
  const engine = await deps.engineFor(project);
  if (engine.ok) {
    const inv = await engine.value.inventory();
    if (inv.ok && inv.value.stemClasses && inv.value.stemClasses.length > 0) {
      const info = Object.fromEntries(inv.value.stemClasses.map((c) => [c.id, c.info]));
      const sigs: ClassSignature[] = inv.value.stemClasses.map(
        ({ id: sigId, pos, features, mpr, canonicalEncoding, entryCount }) => ({
          id: sigId,
          pos,
          features,
          mpr,
          canonicalEncoding,
          entryCount,
        }),
      );
      choices = classPickerFromCatalog(sigs, info);
    }
  }
  if (choices.length === 0) choices = classPickerFromCatalog(currentSigs);
  // Keep any class the stem already has at the top of the picker so keeping it is one Enter press.
  const currentSet = new Set(entry.signatures);
  const haveIds = new Set(choices.map((c) => c.signature.id));
  const missingCurrent = classPickerFromCatalog(currentSigs.filter((s) => !haveIds.has(s.id)));
  choices = [...missingCurrent, ...choices].sort(
    (a, b) => Number(currentSet.has(b.signature.id)) - Number(currentSet.has(a.signature.id)),
  );
  const picked = await ui.pickClass(choices, entry.signatures);
  if (!picked) return { ok: true, value: { cancelled: true } };
  const rawStem = await ui.askStem({
    value: entry.stem,
    validate: (s) => (s.trim() === "" ? "A stem is needed." : undefined),
  });
  if (rawStem === undefined) return { ok: true, value: { cancelled: true } };
  const stem = rawStem.trim().normalize("NFC");
  if (stem === "") {
    return { ok: false, error: { code: "invalid_stem", message: "a stem cannot be empty" } };
  }
  const rawGloss = await ui.askGloss({ value: entry.gloss });
  if (rawGloss === undefined) return { ok: true, value: { cancelled: true } };
  const gloss = rawGloss.trim();
  const keptExisting = currentSet.has(picked.signature.id);
  if (stem === entry.stem && gloss === entry.gloss && keptExisting) {
    return { ok: true, value: { cancelled: false, unchanged: true } };
  }
  const nextSignatures = keptExisting ? currentSigs : [picked.signature, ...currentSigs.slice(1)];
  const saved = await editStem(
    deps,
    project,
    id,
    { stem, gloss, signatures: nextSignatures },
    {
      expectedRevision: expectedRevision.value,
      expectedTarget: {
        workspaceDir: target.value.workspaceDir,
        lang: target.value.lang,
        ...(target.value.projectPath ? { projectPath: target.value.projectPath } : {}),
      },
    },
  );
  if (!saved.ok) return saved;
  return { ok: true, value: { cancelled: false, unchanged: false, saved: saved.value } };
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

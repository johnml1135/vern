import {
  type Accepted,
  type AcceptItem,
  type AcceptTarget,
  acceptRoots,
  type ClassChoice,
  classPickerFromIndex,
  type PanGlossEngine,
  type Result,
  supportsOp,
} from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";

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
      error: { code: "no_workspace", message: "open a workspace folder to keep added roots" },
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

export interface Saved {
  written: Accepted;
  /** The new roots reached the running PanGloss, or why they did not; undefined: it lacks `lexicon` (saved either way). */
  applied: Result<void> | undefined;
}

/**
 * Writes the items as Added stems, then hands PanGloss the new lexicon (`lexicon`; without it the roots are only
 * saved). A write that fails is the error; a lexicon that did not apply is in `applied`, the roots being saved.
 */
export async function saveStems(
  deps: Pick<StemStoreDeps, "engineFor"> & { store(project: string): Result<AcceptTarget> },
  project: string,
  items: readonly AcceptItem[],
): Promise<Result<Saved>> {
  const target = deps.store(project);
  if (!target.ok) return target;
  const written = acceptRoots(target.value, items);
  if (!written.ok) return written;
  const engine = await deps.engineFor(project);
  if (!engine.ok) return engine;
  const applied = supportsOp(engine.value, "lexicon")
    ? await engine.value.lexicon(written.value.document)
    : undefined;
  return { ok: true, value: { written: written.value, applied } };
}

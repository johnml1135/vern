import { addRoot, emptyDocument, removeRoot, restoreRoot, updateRoot } from "./document.ts";
import { readRoots, rootsRevision, writeRoots } from "./store.ts";
import type { ClassSignature, LexiconDocument, RootsResult, SuppliedEntry } from "./types.ts";

/** One root to add: the stem as accepted (possibly edited), its gloss and its class. */
export interface AcceptItem {
  stem: string;
  gloss: string;
  class: ClassSignature;
}

/** Where the roots of a language live and what a new document is called. */
export interface AcceptTarget {
  workspaceDir: string;
  /** The project's default vernacular tag: `roots.<lang>.json`. */
  lang: string;
  /** The open FieldWorks project's path, for the write guard. */
  projectPath?: string;
  /** The document's `grammarName` when no file exists yet. */
  grammarName: string;
  /** The document's `glossLanguage` when no file exists yet. */
  glossLanguage: string | null;
}

export interface Accepted {
  /** The whole document as written; this is what `lexicon` is sent. */
  document: LexiconDocument;
  added: SuppliedEntry[];
  /** Items already in the file (same stem and class): left as they were. */
  skipped: AcceptItem[];
  path: string;
}

/**
 * Adds the items as Added stems to `.pangloss/roots.<lang>.json` in one write, with the revision it read (a
 * changed file is refused, never overwritten). An item whose stem and class are already there is skipped.
 */
export function acceptRoots(
  target: AcceptTarget,
  items: readonly AcceptItem[],
): RootsResult<Accepted> {
  const revision = rootsRevision(target.workspaceDir, target.lang);
  if (!revision.ok) return revision;
  const read = readRoots(target.workspaceDir, target.lang);
  if (!read.ok) return read;
  let doc: LexiconDocument =
    read.value ?? emptyDocument(target.grammarName, "", target.glossLanguage);
  // A new file starts with an empty fingerprint: vern cannot compute PanGloss's (the sha256 of the grammar's full
  // semantic hash). The `lexicon` answer carries the exact value (`grammarFingerprint`, PanGloss #1129) and
  // `recordFingerprint` stores it right after, so the saved file ends up with the grammar's own fingerprint.
  const added: SuppliedEntry[] = [];
  const skipped: AcceptItem[] = [];
  for (const item of items) {
    const stem = item.stem.trim().normalize("NFC");
    const have = doc.entries.some(
      (e) => e.stem.normalize("NFC") === stem && e.signatures.includes(item.class.id),
    );
    if (have) {
      skipped.push(item);
      continue;
    }
    const r = addRoot(doc, { stem, gloss: item.gloss, signatures: [item.class] });
    if (!r.ok) return r;
    doc = r.value.document;
    added.push(r.value.entry);
  }
  if (added.length === 0) {
    return {
      ok: true,
      value: { document: doc, added, skipped, path: "" },
    };
  }
  const written = writeRoots(target.workspaceDir, target.lang, doc, {
    expectedRevision: revision.value,
    ...(target.projectPath ? { projectPath: target.projectPath } : {}),
  });
  if (!written.ok) return written;
  return { ok: true, value: { document: doc, added, skipped, path: written.value } };
}

/**
 * Stores the grammar's own fingerprint (the `lexicon` answer's `grammarFingerprint`) in the roots file, as
 * `sourceGrammarFingerprint`, so the next load is an exact match. `from` is what the file carried: empty for a new
 * file, otherwise the grammar the roots were last checked against. Nothing is written when they are equal; a file
 * changed meanwhile is refused, not overwritten.
 */
export function recordFingerprint(
  target: AcceptTarget,
  fingerprint: string,
): RootsResult<{ from: string; stored: boolean }> {
  const revision = rootsRevision(target.workspaceDir, target.lang);
  if (!revision.ok) return revision;
  const read = readRoots(target.workspaceDir, target.lang);
  if (!read.ok) return read;
  if (read.value === undefined) return { ok: true, value: { from: "", stored: false } };
  const from = read.value.sourceGrammarFingerprint;
  if (from === fingerprint) return { ok: true, value: { from, stored: false } };
  const written = writeRoots(
    target.workspaceDir,
    target.lang,
    { ...read.value, sourceGrammarFingerprint: fingerprint },
    {
      expectedRevision: revision.value,
      ...(target.projectPath ? { projectPath: target.projectPath } : {}),
    },
  );
  if (!written.ok) return written;
  return { ok: true, value: { from, stored: true } };
}

/** Updates one Added stem in place in `.pangloss/roots.<lang>.json`, keeping its `id`. */
export function updateRootInFile(
  target: AcceptTarget,
  id: string,
  item: { stem: string; gloss: string; signatures: ClassSignature[] },
  opts: { expectedRevision?: string } = {},
): RootsResult<{ document: LexiconDocument; entry: SuppliedEntry; path: string }> {
  const revision = rootsRevision(target.workspaceDir, target.lang);
  if (!revision.ok) return revision;
  if (opts.expectedRevision !== undefined && revision.value !== opts.expectedRevision) {
    return {
      ok: false,
      error: {
        code: "revision_conflict",
        message: "The added words file changed since you opened this stem; try again.",
      },
    };
  }
  const read = readRoots(target.workspaceDir, target.lang);
  if (!read.ok) return read;
  if (!read.value) {
    return { ok: false, error: { code: "not_found", message: "no added words file exists yet" } };
  }
  const updated = updateRoot(read.value, id, {
    stem: item.stem.trim().normalize("NFC"),
    gloss: item.gloss,
    signatures: item.signatures,
  });
  if (!updated.ok) return updated;
  const written = writeRoots(target.workspaceDir, target.lang, updated.value.document, {
    expectedRevision: opts.expectedRevision ?? revision.value,
    ...(target.projectPath ? { projectPath: target.projectPath } : {}),
  });
  if (!written.ok) return written;
  return {
    ok: true,
    value: { document: updated.value.document, entry: updated.value.entry, path: written.value },
  };
}

/** Removes one Added stem by `id` from `.pangloss/roots.<lang>.json`. */
export function removeRootInFile(
  target: AcceptTarget,
  id: string,
): RootsResult<{
  document: LexiconDocument;
  removed: SuppliedEntry;
  removedSignatures: ClassSignature[];
  path: string;
}> {
  const revision = rootsRevision(target.workspaceDir, target.lang);
  if (!revision.ok) return revision;
  const read = readRoots(target.workspaceDir, target.lang);
  if (!read.ok) return read;
  if (!read.value) {
    return { ok: false, error: { code: "not_found", message: "no added words file exists yet" } };
  }
  const removed = removeRoot(read.value, id);
  if (!removed.ok) return removed;
  const written = writeRoots(target.workspaceDir, target.lang, removed.value.document, {
    expectedRevision: revision.value,
    ...(target.projectPath ? { projectPath: target.projectPath } : {}),
  });
  if (!written.ok) return written;
  return {
    ok: true,
    value: { ...removed.value, path: written.value },
  };
}

/** Restores a previously removed Added stem to `.pangloss/roots.<lang>.json`. */
export function restoreRootInFile(
  target: AcceptTarget,
  entry: SuppliedEntry,
  signatures: readonly ClassSignature[],
): RootsResult<{ document: LexiconDocument; entry: SuppliedEntry; path: string }> {
  const revision = rootsRevision(target.workspaceDir, target.lang);
  if (!revision.ok) return revision;
  const read = readRoots(target.workspaceDir, target.lang);
  if (!read.ok) return read;
  const doc = read.value ?? emptyDocument(target.grammarName, "", target.glossLanguage);
  const restored = restoreRoot(doc, entry, signatures);
  if (!restored.ok) return restored;
  const written = writeRoots(target.workspaceDir, target.lang, restored.value.document, {
    expectedRevision: revision.value,
    ...(target.projectPath ? { projectPath: target.projectPath } : {}),
  });
  if (!written.ok) return written;
  return {
    ok: true,
    value: { document: restored.value.document, entry: restored.value.entry, path: written.value },
  };
}

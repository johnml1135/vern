import { addRoot, emptyDocument } from "./document.ts";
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
  // The fingerprint is empty on purpose. PanGloss compares the sha256 of the grammar's FULL 64-hex semantic hash
  // (pg-lexicon runtime.rs `grammar_source_fingerprint`), but `ready.grammarIdParts.semantic` is only its first 32
  // hex, so vern cannot compute it. An empty one makes PanGloss re-check every stem against the grammar (correct,
  // only slower); `exactMatch` is then always false and is not a problem. Interim: sillsdev/PanGloss#1127 adds `grammarFingerprint` to the
  // `lexicon` answer, the exact value to store here; use it then and keep "" until it ships.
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

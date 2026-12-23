import {
  emptyDocument,
  inactiveNotice,
  type LexiconDocument,
  lexiconContent,
  type PanGlossEngine,
  refusalNotice,
} from "@vern/engine";

const NOTHING = lexiconContent(emptyDocument("", "", null));

/**
 * Hands each running PanGloss the roots file of its project as it is on disk now: after a pull, a hand edit, a swapped
 * or removed folder (#689). A serve that was last sent the same roots is left alone, which covers Vern's own writes.
 * `read` answers the file's document, `"none"` when there is no file (the roots are taken back), and undefined when
 * the file cannot be read (PanGloss keeps what it holds). Writes nothing. True when some serve took new roots.
 */
export async function sendRoots(
  engines: readonly { project: string; engine: PanGlossEngine }[],
  read: (project: string) => LexiconDocument | "none" | undefined,
  heard: (project: string, notice: string | undefined) => void,
): Promise<boolean> {
  const sent = await Promise.all(
    engines.map(async ({ project, engine }) => {
      const found = read(project);
      if (found === undefined) return false;
      const doc = found === "none" ? emptyDocument(project, "", null) : found;
      if ((engine.sentLexicon?.() ?? NOTHING) === lexiconContent(doc)) return false;
      const applied = await engine.lexicon(doc);
      if (applied.ok) heard(project, inactiveNotice(applied.value));
      else if (applied.error.code !== "disposed" && applied.error.code !== "cancelled")
        heard(project, refusalNotice(applied.error));
      return applied.ok;
    }),
  );
  return sent.includes(true);
}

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
 * `read` answers the file's document, an empty one when there is no file (the roots are taken back), and undefined
 * when the file cannot be read (PanGloss keeps what it holds). Writes nothing. True when some serve took new roots.
 */
export async function sendRoots(
  engines: readonly { project: string; engine: PanGlossEngine }[],
  read: (project: string) => LexiconDocument | undefined,
  heard: (project: string, notice: string | undefined) => void,
): Promise<boolean> {
  const sent = await Promise.all(
    engines.map(async ({ project, engine }) => {
      let taken = false;
      let tried: string | undefined;
      // Read again after each answer: a send waits for a grammar that is loading, and the file can change meanwhile.
      for (;;) {
        const doc = read(project);
        if (doc === undefined) return taken;
        const content = lexiconContent(doc);
        if (content === tried) return taken;
        const held = engine.sentLexicon?.();
        if ((held?.content ?? NOTHING) === content) {
          // The file is what PanGloss holds: a refusal said of another text of it no longer holds.
          heard(project, held?.notice);
          return taken;
        }
        tried = content;
        const applied = await engine.lexicon(doc);
        if (applied.ok) {
          taken = true;
          heard(project, inactiveNotice(applied.value));
        } else if (applied.error.code === "disposed" || applied.error.code === "cancelled")
          return taken;
        else heard(project, refusalNotice(applied.error));
      }
    }),
  );
  return sent.includes(true);
}

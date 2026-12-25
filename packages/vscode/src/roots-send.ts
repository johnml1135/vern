import { readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  emptyDocument,
  inactiveNotice,
  type LexiconDocument,
  lexiconContent,
  PANGLOSS_DIR,
  type PanGlossEngine,
  readRoots,
  refusalNotice,
  rootsPath,
} from "@vern/engine";
import { type RefusalLocation, refusalLocation } from "./refusal-location.ts";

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
  heard: (project: string, notice: string | undefined, location?: RefusalLocation) => void,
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
        else heard(project, refusalNotice(applied.error), refusalLocation(applied.error));
      }
    }),
  );
  return sent.includes(true);
}

/**
 * Says that a roots file cannot be read (a merge conflict, a typo), once until it reads again or goes (#695): of the
 * files already in `folder` at once, then of each path handed to the result.
 */
export function unreadableRoots(
  warn: (message: string) => void,
  folder?: string,
): (path: string) => void {
  const told = new Set<string>();
  const tell = (path: string): void => {
    const lang = /^roots\.(.+)\.json$/.exec(basename(path))?.[1];
    const folder = dirname(dirname(path));
    if (!lang || !rootsPath(folder, lang).ok) return;
    const read = readRoots(folder, lang);
    if (read.ok) told.delete(path);
    else if (!told.has(path)) {
      told.add(path);
      warn(
        `Vern: .pangloss/${basename(path)} cannot be read, so its roots are not taken until it is fixed: ${read.error.message}`,
      );
    }
  };
  if (folder) {
    const dir = join(folder, PANGLOSS_DIR);
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      // No `.pangloss` folder yet: nothing to read.
    }
    for (const name of names) tell(join(dir, name));
  }
  return tell;
}

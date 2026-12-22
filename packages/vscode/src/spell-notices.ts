import { basename, join } from "node:path";

/** The part of a `vscode.Memento` the notices use. */
export interface Memento {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): PromiseLike<void> | void;
}

/** A 0.4.0 word list in `.pangloss/`: `words.<language>.txt` or `ignore.<language>.txt`. */
const OLD_LIST = /^(?:words|ignore)\..+\.txt$/;

const TXT_KEY = "vern.spell.txtListsNoticed";
const GUESS_KEY = "vern.spell.guessBannerShown";

/**
 * 0.4.0 kept word lists in `<folder>/.pangloss/{words,ignore}.<language>.txt`. They are not read and not converted:
 * a folder that has them gets one message, once per workspace folder. Returns the folders told about now.
 */
export async function noticeOldWordLists(opts: {
  roots: readonly string[];
  memento: Memento;
  /** The file names in a directory; none when it is missing. */
  list(dir: string): readonly string[];
  show(message: string): void;
  log(line: string): void;
}): Promise<string[]> {
  const told = new Set(opts.memento.get<string[]>(TXT_KEY) ?? []);
  const now: string[] = [];
  for (const root of opts.roots) {
    if (told.has(root)) continue;
    const dir = join(root, ".pangloss");
    let old: string[];
    try {
      old = opts.list(dir).filter((n) => OLD_LIST.test(n));
    } catch (e) {
      opts.log(`Vern: could not look for old word lists in ${dir}: ${(e as Error).message}`);
      continue;
    }
    if (old.length === 0) continue;
    now.push(root);
    told.add(root);
    opts.show(
      `Vern no longer uses the word lists from version 0.4.0 in ${basename(root)}/.pangloss (${old.join(", ")}), so those words are marked again. The files are still there.`,
    );
  }
  if (now.length > 0) await opts.memento.update(TXT_KEY, [...told]);
  return now;
}

/** The guess banner is shown once ever per workspace. True when it was shown now. */
export async function noticeGuessOnce(memento: Memento, show: () => void): Promise<boolean> {
  if (memento.get<boolean>(GUESS_KEY) === true) return false;
  await memento.update(GUESS_KEY, true);
  show();
  return true;
}

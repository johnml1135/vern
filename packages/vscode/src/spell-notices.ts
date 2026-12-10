import { join } from "node:path";

/** The part of a `vscode.Memento` the notices use. */
export interface Memento {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): PromiseLike<void> | void;
}

/** The old place of the ignore lists, which is no longer read. */
export const LEGACY_SPELL_DIR = join(".vern", "spell");

const LEGACY_KEY = "vern.spell.legacyListsNoticed";
const GUESS_KEY = "vern.spell.guessBannerShown";

/**
 * Word lists used to live in `<folder>/.vern/spell/<language>.txt`. They are not read any more and not converted:
 * a folder that still has them gets one information message, once per workspace folder, naming the new files.
 * Returns the folders told about now.
 */
export async function noticeLegacyLists(opts: {
  roots: readonly string[];
  memento: Memento;
  exists(path: string): boolean;
  show(message: string): void;
}): Promise<string[]> {
  const told = new Set(opts.memento.get<string[]>(LEGACY_KEY) ?? []);
  const now: string[] = [];
  for (const root of opts.roots) {
    if (told.has(root) || !opts.exists(join(root, LEGACY_SPELL_DIR))) continue;
    now.push(root);
    told.add(root);
    opts.show(
      `Vern: ${join(root, LEGACY_SPELL_DIR)} is no longer read. Word lists now live in .pangloss/ignore.<language>.txt (Ignore word) and .pangloss/words.<language>.txt (accepted words); copy the words over by hand.`,
    );
  }
  if (now.length > 0) await opts.memento.update(LEGACY_KEY, [...told]);
  return now;
}

/** The guess banner is shown once ever per workspace. True when it was shown now. */
export async function noticeGuessOnce(memento: Memento, show: () => void): Promise<boolean> {
  if (memento.get<boolean>(GUESS_KEY) === true) return false;
  await memento.update(GUESS_KEY, true);
  show();
  return true;
}

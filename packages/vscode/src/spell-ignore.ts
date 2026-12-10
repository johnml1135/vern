import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { PANGLOSS_DIR, parseWordList, type WordListKind, wordListPath } from "@vern/engine";

export { PANGLOSS_DIR };

/** `<workspace folder>/.pangloss/ignore.<language>.txt` (decisions O17). */
export const ignoreFilePath = (root: string, lang: string | undefined): string =>
  wordListPath(root, "ignore", lang);

/** `<workspace folder>/.pangloss/words.<language>.txt`: words accepted as correct. */
export const wordsFilePath = (root: string, lang: string | undefined): string =>
  wordListPath(root, "words", lang);

export const parseIgnoreList = parseWordList;

/**
 * Plain word lists of one kind (`ignore` or `words`) per workspace folder and language. Read once and kept until
 * `invalidate` (the host calls it when a list file changes on disk); `add` appends a line and updates what is kept.
 */
export class IgnoreLists {
  readonly #sets = new Map<string, Set<string>>();
  readonly #kind: WordListKind;

  constructor(kind: WordListKind = "ignore") {
    this.#kind = kind;
  }

  async load(root: string, lang: string | undefined): Promise<ReadonlySet<string>> {
    const path = wordListPath(root, this.#kind, lang);
    const kept = this.#sets.get(path);
    if (kept) return kept;
    let set: Set<string>;
    try {
      set = parseWordList(await readFile(path, "utf8"));
    } catch (e) {
      // A missing list is an empty one; any other failure is real and surfaces.
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      set = new Set();
    }
    this.#sets.set(path, set);
    return set;
  }

  /** Add `word` (NFC) to the list of `lang`, creating the file and folder when needed. Returns the file's path. */
  async add(root: string, lang: string | undefined, word: string): Promise<string> {
    return (await this.addAll(root, lang, [word]))[0] as string;
  }

  /** Add several words in one write. Returns `[path, number of words that were new]`. */
  async addAll(
    root: string,
    lang: string | undefined,
    words: readonly string[],
  ): Promise<[path: string, added: number]> {
    const path = wordListPath(root, this.#kind, lang);
    const set = new Set(await this.load(root, lang));
    const fresh = [...new Set(words.map((w) => w.normalize("NFC")))].filter((w) => !set.has(w));
    if (fresh.length > 0) {
      await mkdir(dirname(path), { recursive: true });
      // A hand-edited file may lack its last newline: the new word must not glue onto the old one.
      const lead = await readFile(path, "utf8").then(
        (t) => (t !== "" && !t.endsWith("\n") ? "\n" : ""),
        () => "",
      );
      await appendFile(path, `${lead}${fresh.join("\n")}\n`, "utf8");
      for (const w of fresh) set.add(w);
      this.#sets.set(path, set);
    }
    return [path, fresh.length];
  }

  /** A list file changed on disk: read every list again on next use. */
  invalidate(): void {
    this.#sets.clear();
  }
}

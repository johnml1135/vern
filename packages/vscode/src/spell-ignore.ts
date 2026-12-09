import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** The ignore list of a language lives at `<workspace folder>/.vern/spell/<language>.txt`. */
export const IGNORE_DIR = join(".vern", "spell");

/** A tag keeps its letters, digits and `-`; any other character becomes `~hex~`, so two tags never share a file. */
const safe = (lang: string | undefined) =>
  (lang ?? "").replace(/[^A-Za-z0-9-]/g, (c) => `~${(c.codePointAt(0) ?? 0).toString(16)}~`) ||
  "default";

export const ignoreFilePath = (root: string, lang: string | undefined): string =>
  join(root, IGNORE_DIR, `${safe(lang)}.txt`);

/** One word per line, NFC; blank lines and lines starting with `#` are comments. */
export function parseIgnoreList(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line !== "" && !line.startsWith("#")) out.add(line.normalize("NFC"));
  }
  return out;
}

/**
 * Plain word lists per workspace folder and language. Read once and kept until `invalidate` (the host calls it
 * when a list file changes on disk); `add` appends a line and updates what is kept.
 */
export class IgnoreLists {
  readonly #sets = new Map<string, Set<string>>();

  async load(root: string, lang: string | undefined): Promise<ReadonlySet<string>> {
    const path = ignoreFilePath(root, lang);
    const kept = this.#sets.get(path);
    if (kept) return kept;
    let set: Set<string>;
    try {
      set = parseIgnoreList(await readFile(path, "utf8"));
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
    const path = ignoreFilePath(root, lang);
    const set = new Set(await this.load(root, lang));
    const w = word.normalize("NFC");
    if (!set.has(w)) {
      await mkdir(join(root, IGNORE_DIR), { recursive: true });
      // A hand-edited file may lack its last newline: the new word must not glue onto the old one.
      const lead = await readFile(path, "utf8").then(
        (t) => (t !== "" && !t.endsWith("\n") ? "\n" : ""),
        () => "",
      );
      await appendFile(path, `${lead}${w}\n`, "utf8");
      set.add(w);
      this.#sets.set(path, set);
    }
    return path;
  }

  /** A list file changed on disk: read every list again on next use. */
  invalidate(): void {
    this.#sets.clear();
  }
}

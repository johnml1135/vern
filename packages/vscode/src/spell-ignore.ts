import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import {
  PANGLOSS_DIR,
  parseWordListsToml,
  type Result,
  type WordListKind,
  type WordLists,
  WordListsError,
  type WordListsPatchRequest,
  type WordListsReport,
  wordListPath,
} from "@vern/engine";
import { refusalLocation } from "./refusal-location.ts";

/** Delegates lossless TOML patching of `pangloss-word-lists/v2` to PanGloss (`mode: "patch"`, `#1746`). */
export type WordListsPatcher = (request: WordListsPatchRequest) => Promise<Result<WordListsReport>>;

export { PANGLOSS_DIR };

/** `<workspace folder>/.pangloss/word-lists.<language>.toml`: the accepted and ignored words of a language. */
export const wordListsFilePath = wordListPath;

/** The tag in a word-list file's name (`word-lists.<tag>.toml`, `~hex~` decoded), or undefined for another file. */
export function languageOfListFile(path: string): string | undefined {
  const m = /^word-lists\.(.+)\.toml$/.exec(basename(path));
  if (!m?.[1]) return undefined;
  const tag = m[1].replace(/~([0-9a-f]+)~/g, (_, h: string) =>
    String.fromCodePoint(Number.parseInt(h, 16)),
  );
  return tag === "default" ? undefined : tag;
}

/** A path as a key: resolved, and lower case on Windows, where drive letters and folders are not case sensitive. */
export const samePath = (p: string): string =>
  process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p);

/**
 * The words whose place changed between two readings of a language's lists (a word added, dropped, or moved from one list
 * to the other), as NFC. An absent reading is no change at all (a file that could not be read), so nothing is named.
 */
export function changedWords(
  before: WordLists | undefined,
  after: WordLists | undefined,
): string[] {
  if (!before || !after) return [];
  const place = (l: WordLists) => {
    const m = new Map<string, string>();
    for (const w of l.accepted) m.set(w, "accepted");
    for (const w of l.ignored) m.set(w, "ignored");
    return m;
  };
  const a = place(before);
  const b = place(after);
  const out = new Set<string>();
  for (const [w, k] of a) if (b.get(w) !== k) out.add(w.normalize("NFC"));
  for (const [w, k] of b) if (a.get(w) !== k) out.add(w.normalize("NFC"));
  return [...out];
}

/** The words of both lists as written (NFC): what a draw-time lookup compares against. */
export const listedWords = (lists: WordLists): Set<string> =>
  new Set([...lists.accepted, ...lists.ignored].map((w) => w.normalize("NFC")));

/**
 * The `pangloss-word-lists/v2` files of the workspace, one per folder and language. Read once and kept until
 * `invalidate` (the host calls it when a file changes on disk). Writes delegate to PanGloss `wordLists` `mode: "patch"`
 * (`#1746`), preserving comments, layout, BOM, and line endings. The host sends the text to PanGloss (`wordLists`).
 *
 * `lang` is a concrete tag (the host maps a span with no declared language to the project's default vernacular tag
 * first). `undefined` stands for no project at all and is the file `word-lists.default.toml`.
 */
export class WordListStore {
  readonly #patch: WordListsPatcher;
  readonly #lists = new Map<string, WordLists>();
  /** The last write of each file: the next one starts its read when that is done. */
  readonly #turns = new Map<string, Promise<unknown>>();

  constructor(patch: WordListsPatcher) {
    this.#patch = patch;
  }

  /**
   * One read-change-write of a file at a time, or two adds started together read the same text and one word is lost
   * (#696). This window only: another VS Code window on the same folder is not waited for.
   */
  #inTurn<T>(path: string, write: () => Promise<T>): Promise<T> {
    const key = samePath(path);
    const next = (this.#turns.get(key) ?? Promise.resolve()).then(write);
    this.#turns.set(
      key,
      next.catch(() => {}),
    );
    return next;
  }

  /** The lists of `lang` in `root`: empty when there is no file. Throws `WordListsError` for a file PanGloss would refuse. */
  async load(root: string, lang: string | undefined): Promise<WordLists> {
    const path = wordListPath(root, lang);
    const kept = this.#lists.get(samePath(path));
    if (kept) return kept;
    const text = await this.readRaw(root, lang);
    const lists =
      text === undefined
        ? { language: lang ?? "default", accepted: [], ignored: [] }
        : parseWordListsToml(text);
    this.#lists.set(samePath(path), lists);
    return lists;
  }

  /** The file's text exactly as it is on disk (comments included), or undefined when there is no file. */
  async readRaw(root: string, lang: string | undefined): Promise<string | undefined> {
    try {
      return await readFile(wordListPath(root, lang), "utf8");
    } catch (e) {
      // A missing list is an empty one; any other failure is real and surfaces.
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      return undefined;
    }
  }

  /** Every word of both lists of `lang` (NFC); empty when there is no file. */
  async listed(root: string, lang: string | undefined): Promise<ReadonlySet<string>> {
    return listedWords(await this.load(root, lang));
  }

  /**
   * Parses `before` when present and valid so callers can short-circuit no-op writes and count new words.
   * Malformed documents return `undefined` so PanGloss's `mode: "patch"` rejects them with its own message and location.
   */
  #tryParse(before: string | undefined, lang: string | undefined): WordLists | undefined {
    if (before === undefined || before.trim() === "")
      return { language: lang ?? "default", accepted: [], ignored: [] };
    try {
      return parseWordListsToml(before);
    } catch {
      return undefined;
    }
  }

  /**
   * Puts `words` on `kind` (a word leaves the other list) via PanGloss `mode: "patch"`. Returns its path, how many
   * words were new to that list, and the text written. Nothing is written when every word is already there.
   */
  async addAll(
    root: string,
    lang: string | undefined,
    kind: WordListKind,
    words: readonly string[],
  ): Promise<{ path: string; added: number; text: string | undefined }> {
    return this.#inTurn(wordListPath(root, lang), () => this.#addAll(root, lang, kind, words));
  }

  async #addAll(
    root: string,
    lang: string | undefined,
    kind: WordListKind,
    words: readonly string[],
  ): Promise<{ path: string; added: number; text: string | undefined }> {
    const path = wordListPath(root, lang);
    this.invalidate(path);
    const before = await this.readRaw(root, lang);
    const hasDoc = before !== undefined && before.trim() !== "";
    const beforeLists = this.#tryParse(before, lang);
    let added = new Set(words.map((w) => w.normalize("NFD"))).size;
    if (beforeLists) {
      const here = new Set(beforeLists[kind]);
      added = new Set(words.map((w) => w.normalize("NFD")).filter((w) => !here.has(w))).size;
      if (added === 0) {
        this.#lists.set(samePath(path), beforeLists);
        return { path, added: 0, text: undefined };
      }
    }
    return this.#applyPatch(path, before, hasDoc, lang, kind, words, "move", added);
  }

  /** `addAll` for one word. */
  async add(
    root: string,
    lang: string | undefined,
    kind: WordListKind,
    word: string,
  ): Promise<{ path: string; added: number; text: string | undefined }> {
    return this.addAll(root, lang, kind, [word]);
  }

  /**
   * Merges FieldWorks' added words into `accepted` via PanGloss `mode: "patch"` (`onConflict: "skip"`). A word already
   * `ignored` stays ignored: the person said not to flag it, and a word in both lists is refused by PanGloss. `added`
   * counts the words that were new to `accepted`.
   */
  async mergeAccepted(
    root: string,
    lang: string | undefined,
    words: readonly string[],
  ): Promise<{
    path: string;
    added: number;
    kept: number;
    /** The words new to `accepted`, as NFC. */
    words: string[];
    text: string | undefined;
  }> {
    return this.#inTurn(wordListPath(root, lang), () => this.#merge(root, lang, words));
  }

  async #merge(root: string, lang: string | undefined, words: readonly string[]) {
    const path = wordListPath(root, lang);
    this.invalidate(path);
    const before = await this.readRaw(root, lang);
    const hasDoc = before !== undefined && before.trim() !== "";
    const beforeLists = this.#tryParse(before, lang);
    const nfd = [...new Set(words.map((w) => w.normalize("NFD")))];
    let kept = 0;
    let fresh = nfd;
    if (beforeLists) {
      const ignored = new Set(beforeLists.ignored);
      const accepted = new Set(beforeLists.accepted);
      kept = nfd.filter((w) => ignored.has(w)).length;
      fresh = nfd.filter((w) => !ignored.has(w) && !accepted.has(w));
      if (fresh.length === 0) {
        this.#lists.set(samePath(path), beforeLists);
        return { path, added: 0, kept, words: [], text: undefined };
      }
    }
    const r = await this.#applyPatch(
      path,
      before,
      hasDoc,
      lang,
      "accepted",
      fresh,
      "skip",
      fresh.length,
    );
    return {
      ...r,
      kept,
      words: r.added === 0 ? [] : fresh.map((w) => w.normalize("NFC")),
    };
  }

  async #applyPatch(
    path: string,
    before: string | undefined,
    hasDoc: boolean,
    lang: string | undefined,
    kind: WordListKind,
    words: readonly string[],
    onConflict: "move" | "skip",
    added: number,
  ): Promise<{ path: string; added: number; text: string | undefined }> {
    const r = await this.#patch({
      ...(hasDoc ? { document: before } : { language: lang ?? "default" }),
      edits: [{ op: "add", list: kind, words: [...words], onConflict }],
    });
    if (!r.ok) {
      const loc = refusalLocation(r.error);
      if (r.error.code === "bad_request") throw new WordListsError(r.error.message, loc);
      throw new Error(r.error.message);
    }
    const text = r.value.patchedDocument;
    if (!r.value.documentChanged && hasDoc) {
      return { path, added: 0, text: undefined };
    }
    if (text === undefined) {
      throw new Error("PanGloss returned no patchedDocument for the word list patch.");
    }
    const lists = parseWordListsToml(text);
    await mkdir(dirname(path), { recursive: true });
    // Write beside the file and rename over it, so a watcher or PanGloss never reads half of it.
    const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
    try {
      await writeFile(tmp, text, "utf8");
      await rename(tmp, path);
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
    this.#lists.set(samePath(path), lists);
    return { path, added, text };
  }

  /** A list file changed on disk: read it again on next use. */
  invalidate(path?: string): void {
    if (path === undefined) this.#lists.clear();
    else this.#lists.delete(samePath(path));
  }
}

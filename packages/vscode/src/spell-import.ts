import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { dictionaryFileFor, parseHunspellDic } from "@vern/engine";
import type { IgnoreLists } from "./spell-ignore.ts";

export interface ImportedWords {
  lang: string;
  file: string;
  /** Words in the FieldWorks file. */
  total: number;
  /** Words that were not in `words.<lang>.txt` yet. */
  added: number;
}

/**
 * Copies FieldWorks' added words (`<dir>/<id>.dic`, one file per writing system) into `words.<lang>.txt` of the
 * workspace folder, for each of `languages`. The FieldWorks folder is only read. A language with no file is left
 * out; a folder that cannot be read is an error for the caller to show.
 *
 * Rule for a span with no declared language: its words are read from `words.default.txt`, and such a span is in the
 * project's default vernacular language, so that language's FieldWorks words are also written there (`defaultLanguage`).
 */
export async function importFieldWorksWords(opts: {
  dir: string;
  root: string;
  languages: readonly string[];
  /** The project's default vernacular language: the one an undeclared span is in. */
  defaultLanguage?: string;
  words: IgnoreLists;
}): Promise<ImportedWords[]> {
  const files = await readdir(opts.dir);
  const out: ImportedWords[] = [];
  for (const lang of new Set(opts.languages)) {
    const file = dictionaryFileFor(lang, files);
    if (!file) continue;
    const words = parseHunspellDic(await readFile(join(opts.dir, file), "utf8"));
    const [, added] = await opts.words.addAll(opts.root, lang, words);
    if (lang === opts.defaultLanguage) await opts.words.addAll(opts.root, undefined, words);
    out.push({ lang, file, total: words.length, added });
  }
  return out;
}

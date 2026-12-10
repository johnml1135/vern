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
 */
export async function importFieldWorksWords(opts: {
  dir: string;
  root: string;
  languages: readonly string[];
  words: IgnoreLists;
}): Promise<ImportedWords[]> {
  const files = await readdir(opts.dir);
  const out: ImportedWords[] = [];
  for (const lang of new Set(opts.languages)) {
    const file = dictionaryFileFor(lang, files);
    if (!file) continue;
    const words = parseHunspellDic(await readFile(join(opts.dir, file), "utf8"));
    const [, added] = await opts.words.addAll(opts.root, lang, words);
    out.push({ lang, file, total: words.length, added });
  }
  return out;
}

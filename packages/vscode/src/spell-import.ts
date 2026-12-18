import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseWordListsToml } from "@vern/engine";
import type { WordListStore } from "./spell-ignore.ts";

/** One FieldWorks entry `import-fieldworks-words` left out, with its 1-based line (`--json` `skipped[]`). */
export interface SkippedEntry {
  line: number;
  entry: string;
  reason: string;
}

export interface ImportedWords {
  lang: string;
  /** The `.dic` file PanGloss read (its name only). */
  file: string;
  /** Words in the FieldWorks file. */
  total: number;
  /** Words that were not in `accepted` yet. */
  added: number;
  /** Those words (NFC), so a view that shows them can read their class again. */
  addedWords: string[];
  /** Words already `ignored`: they stay ignored, so an explicit "do not flag" is never turned into "accepted". */
  keptIgnored: number;
  /** Entries PanGloss left out (a word with white space after escapes, which no word can match). */
  skipped: SkippedEntry[];
}

/** A language whose import failed: PanGloss's `pangloss.error` `code` and `message`, or why it could not be run. */
export interface FailedImport {
  lang: string;
  code: string;
  message: string;
}

export interface ImportResult {
  done: ImportedWords[];
  /** A language with no `.dic` is in neither list (it has no FieldWorks words); every other refusal is here. */
  failed: FailedImport[];
}

/** What running the pangloss binary gave: its exit code, stdout and stderr. */
export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type RunPanGloss = (binary: string, args: readonly string[]) => Promise<RunResult>;

const runPanGloss: RunPanGloss = (binary, args) =>
  new Promise((resolve) => {
    execFile(
      binary,
      [...args],
      { timeout: 60_000, maxBuffer: 32 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
        resolve({ code, stdout, stderr: stderr || (error && code === -1 ? error.message : "") });
      },
    );
  });

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The `pangloss.error` document of a failed `--json` run, else a line of stderr. */
function errorOf(r: RunResult): { code: string; message: string } {
  try {
    const doc: unknown = JSON.parse(r.stdout);
    if (isObj(doc) && doc.schema === "pangloss.error" && typeof doc.message === "string")
      return { code: typeof doc.code === "string" ? doc.code : "error", message: doc.message };
  } catch {
    // Not JSON: PanGloss never started or died; stderr says why.
  }
  const line = r.stderr.trim().split(/\r?\n/).pop() ?? "";
  return { code: "run_failed", message: line === "" ? `exit code ${r.code}` : line };
}

function skippedOf(doc: unknown): SkippedEntry[] {
  if (!isObj(doc) || !Array.isArray(doc.skipped)) return [];
  return doc.skipped.flatMap((s): SkippedEntry[] =>
    isObj(s) && typeof s.line === "number" && typeof s.entry === "string"
      ? [{ line: s.line, entry: s.entry, reason: typeof s.reason === "string" ? s.reason : "" }]
      : [],
  );
}

/**
 * Merges FieldWorks' added words (`<dir>/<id>.dic`, one file per writing system) into `accepted` of
 * `.pangloss/word-lists.<language>.toml` of the workspace folder, for each of `languages`, with PanGloss's own
 * reader: `pangloss import-fieldworks-words --language <tag> --dir <dir> --out <temp> --json`. PanGloss refuses an
 * existing `--out`, so each run writes into a fresh temporary folder that is removed afterwards. The FieldWorks folder
 * is only read. A word already `ignored` stays ignored. A language with no `.dic` is left out; any other refusal is
 * reported under `failed`, with the message PanGloss gave.
 */
export async function importFieldWorksWords(opts: {
  /** The pangloss binary. */
  binary: string;
  /** The FieldWorks folder, or undefined for PanGloss's own default (Windows reads `%APPDATA%\hunspell`). */
  dir: string | undefined;
  root: string;
  languages: readonly string[];
  store: WordListStore;
  /** Seam for tests: runs the binary. Default: `execFile`. */
  run?: RunPanGloss;
}): Promise<ImportResult> {
  const run = opts.run ?? runPanGloss;
  const done: ImportedWords[] = [];
  const failed: FailedImport[] = [];
  for (const lang of new Set(opts.languages)) {
    const tmp = await mkdtemp(join(tmpdir(), "vern-fw-words-"));
    try {
      const out = join(tmp, "word-lists.toml");
      const r = await run(opts.binary, [
        "import-fieldworks-words",
        "--language",
        lang,
        ...(opts.dir ? ["--dir", opts.dir] : []),
        "--out",
        out,
        "--json",
      ]);
      if (r.code !== 0) {
        const e = errorOf(r);
        if (e.code !== "dictionary_not_found") failed.push({ lang, ...e });
        continue;
      }
      let result: unknown;
      try {
        result = JSON.parse(r.stdout);
      } catch {
        failed.push({ lang, code: "bad_reply", message: "PanGloss's import result is not JSON" });
        continue;
      }
      try {
        const imported = parseWordListsToml(await readFile(out, "utf8"));
        const merged = await opts.store.mergeAccepted(opts.root, lang, imported.accepted);
        done.push({
          lang,
          file: basename(isObj(result) && typeof result.source === "string" ? result.source : ""),
          total: imported.accepted.length,
          added: merged.added,
          addedWords: merged.words,
          keptIgnored: merged.kept,
          skipped: skippedOf(result),
        });
      } catch (e) {
        failed.push({ lang, code: "word_lists", message: (e as Error).message });
      }
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }
  return { done, failed };
}

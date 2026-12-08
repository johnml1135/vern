import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EngineError, Result } from "../types.ts";
import type { ScreenObject } from "./query.ts";
import type { QueryAnswer, QueryScreen, QueryScreenRow } from "./screen.ts";

export interface CliQueryScreenOptions {
  /** Path to the pangloss binary. */
  command: string;
  /** Arguments before `screen`; tests use it to run a script through `node`. */
  prefixArgs?: string[];
  /** What `screen` reads: a `.fwdata` (read only), HC XML or snapshot JSON. */
  grammar: string;
  /** Let the root guesser run. Off by default, as for serve (L7). */
  guess?: boolean;
  timeoutMs?: number;
  /** Keep the query, word list, rows and summary here instead of a removed temp dir. */
  workDir?: string;
}

const QUERY_NAME = "q";
const ANSWERS = new Set<string>(["maybe", "no", "undecided"]);

const fail = <T>(code: string, message: string): Result<T> => ({
  ok: false,
  error: { code, message },
});

const readJson = (path: string): Record<string, unknown> | undefined => {
  try {
    const v: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * `QueryScreen` over the `pangloss screen --query` subprocess (native only; screen.md). Each call is
 * one run, so the lazy DFA tables are rebuilt; the service op (PanGloss #958) replaces this class.
 */
export class CliQueryScreen implements QueryScreen {
  readonly #opts: CliQueryScreenOptions;

  constructor(opts: CliQueryScreenOptions) {
    this.#opts = opts;
  }

  async screen(objects: ScreenObject[], wordforms: string[]): Promise<Result<QueryScreenRow[]>> {
    for (const w of wordforms) {
      if (w === "" || /[\s]/.test(w)) {
        return fail(
          "bad_request",
          `wordform ${JSON.stringify(w)} must be non-empty without whitespace`,
        );
      }
    }
    if (objects.length === 0) return fail("bad_request", "a query needs at least one object");
    if (wordforms.length === 0) return { ok: true, value: [] };

    const keep = this.#opts.workDir;
    const dir = keep ?? mkdtempSync(join(tmpdir(), "vern-screen-"));
    try {
      mkdirSync(dir, { recursive: true });
      const words = join(dir, "wordforms.tsv");
      const queries = join(dir, "queries.json");
      const rows = join(dir, "rows.jsonl");
      const summary = join(dir, "summary.json");
      writeFileSync(words, `${wordforms.join("\n")}\n`);
      writeFileSync(
        queries,
        JSON.stringify({
          schema: "pangloss.screen-queries",
          schemaVersion: 1,
          queries: [{ name: QUERY_NAME, objects }],
        }),
      );
      const run = await this.#run([
        ...(this.#opts.prefixArgs ?? []),
        "screen",
        this.#opts.grammar,
        words,
        "--summary-out",
        summary,
        "--out",
        rows,
        "--query",
        queries,
        this.#opts.guess ? "--guess" : "--guess=false",
      ]);
      if (!run.ok) return run;
      if (run.value !== 0) {
        const doc = readJson(summary);
        if (doc && typeof doc.code === "string") {
          return fail(doc.code, typeof doc.message === "string" ? doc.message : doc.code);
        }
        return fail("screen_failed", `pangloss screen exited ${run.value}`);
      }
      return this.#readRows(rows, summary, wordforms);
    } finally {
      if (!keep) rmSync(dir, { recursive: true, force: true });
    }
  }

  #run(args: string[]): Promise<Result<number>> {
    return new Promise((resolve) => {
      execFile(
        this.#opts.command,
        args,
        { timeout: this.#opts.timeoutMs ?? 600_000, maxBuffer: 16 * 1024 * 1024 },
        (err) => {
          if (!err) return resolve({ ok: true, value: 0 });
          const e = err as NodeJS.ErrnoException & { killed?: boolean };
          if (typeof e.code === "number") return resolve({ ok: true, value: e.code });
          if (e.killed) return resolve(fail("timeout", "pangloss screen timed out"));
          resolve(fail("spawn_failed", e.message));
        },
      );
    });
  }

  #readRows(path: string, summaryPath: string, wordforms: string[]): Result<QueryScreenRow[]> {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (e) {
      return fail("bad_reply", `no rows file: ${e instanceof Error ? e.message : String(e)}`);
    }
    const reasons = (
      readJson(summaryPath)?.queries as Record<string, { code?: string }> | undefined
    )?.[QUERY_NAME];
    const out: QueryScreenRow[] = [];
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      let row: Record<string, unknown>;
      try {
        row = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return fail("bad_reply", "a screen row is not JSON");
      }
      const queries = (row.queries ?? {}) as Record<string, unknown>;
      const answer = queries[QUERY_NAME] ?? row.affected;
      if (typeof answer !== "string" || !ANSWERS.has(answer) || typeof row.wordform !== "string") {
        return fail(
          "bad_reply",
          `screen row ${String(row.index)} has no maybe|no|undecided answer`,
        );
      }
      const qr = (row.queryReasons ?? {}) as Record<string, unknown>;
      const reason = [qr[QUERY_NAME], row.reason, reasons?.code].find((r) => typeof r === "string");
      out.push({
        index: Number(row.index),
        wordform: row.wordform,
        answer: answer as QueryAnswer,
        ...(answer === "undecided" && typeof reason === "string" ? { reason } : {}),
      });
    }
    if (out.length !== wordforms.length) {
      return fail(
        "bad_reply",
        `screen answered ${out.length} rows for ${wordforms.length} wordforms`,
      );
    }
    return { ok: true, value: out };
  }
}

export type { EngineError };

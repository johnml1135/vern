import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EngineError, Result } from "../types.ts";
import type { ScreenObject } from "./query.ts";
import type {
  QueryAnswer,
  QueryMemberStatus,
  QueryScreen,
  QueryScreenOptions,
  QueryScreenResult,
  QueryStatus,
} from "./screen.ts";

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

  get grammar(): string {
    return this.#opts.grammar;
  }

  async screen(
    objects: ScreenObject[],
    wordforms: string[],
    qopts: QueryScreenOptions = {},
  ): Promise<Result<QueryScreenResult>> {
    if (qopts.signal?.aborted) return fail("cancelled", "search cancelled");
    for (const w of wordforms) {
      if (w === "" || /[\s]/.test(w)) {
        return fail(
          "bad_request",
          `wordform ${JSON.stringify(w)} must be non-empty without whitespace`,
        );
      }
    }
    if (objects.length === 0) return fail("bad_request", "a query needs at least one object");
    if (wordforms.length === 0) {
      return { ok: true, value: { rows: [], status: { state: "followed", members: [] } } };
    }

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
      const run = await this.#run(
        [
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
        ],
        qopts.signal,
      );
      if (!run.ok) return run;
      if (run.value.code !== 0) {
        const doc = readJson(summary);
        if (doc && typeof doc.code === "string") {
          return fail(doc.code, typeof doc.message === "string" ? doc.message : doc.code);
        }
        return fail(
          "screen_failed",
          `pangloss screen exited ${run.value.code}${tail(run.value.stderr)}`,
        );
      }
      return this.#readRows(rows, summary, wordforms);
    } finally {
      if (!keep) rmSync(dir, { recursive: true, force: true });
    }
  }

  #run(args: string[], signal?: AbortSignal): Promise<Result<{ code: number; stderr: string }>> {
    return new Promise((resolve) => {
      execFile(
        this.#opts.command,
        args,
        {
          timeout: this.#opts.timeoutMs ?? 600_000,
          maxBuffer: 16 * 1024 * 1024,
          ...(signal ? { signal } : {}),
        },
        (err, _stdout, stderr) => {
          if (!err) return resolve({ ok: true, value: { code: 0, stderr } });
          const e = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null };
          if (typeof e.code === "number")
            return resolve({ ok: true, value: { code: e.code, stderr } });
          if (signal?.aborted) return resolve(fail("cancelled", "search cancelled"));
          if (e.killed && e.signal === "SIGTERM") {
            return resolve(fail("timeout", `pangloss screen timed out${tail(stderr)}`));
          }
          if (e.signal) {
            return resolve(
              fail("screen_killed", `pangloss screen was killed by ${e.signal}${tail(stderr)}`),
            );
          }
          resolve(fail("spawn_failed", e.message));
        },
      );
    });
  }

  #readRows(path: string, summaryPath: string, wordforms: string[]): Result<QueryScreenResult> {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (e) {
      return fail("bad_reply", `no rows file: ${e instanceof Error ? e.message : String(e)}`);
    }
    const summary = readJson(summaryPath);
    const rows: QueryScreenResult["rows"] = [];
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      let row: Record<string, unknown>;
      try {
        row = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return fail("bad_reply", "a screen row is not JSON");
      }
      const at = rows.length;
      const queries = (row.queries ?? {}) as Record<string, unknown>;
      const answer = queries[QUERY_NAME] ?? row.affected;
      if (typeof answer !== "string" || !ANSWERS.has(answer)) {
        return fail("bad_reply", `screen row ${at} has no maybe|no|undecided answer`);
      }
      // Rows come back in input order; the index and the echoed wordform guard against a shifted list.
      if (row.index !== at || row.wordform !== wordforms[at]) {
        return fail(
          "bad_reply",
          `screen row ${at} is for ${JSON.stringify(row.wordform)} at index ${String(row.index)}`,
        );
      }
      const qr = (row.queryReasons ?? {}) as Record<string, unknown>;
      const reason = qr[QUERY_NAME] ?? row.reason;
      rows.push({
        index: at,
        wordform: row.wordform as string,
        answer: answer as QueryAnswer,
        ...(answer === "undecided" && typeof reason === "string" ? { reason } : {}),
      });
    }
    if (rows.length !== wordforms.length) {
      return fail(
        "bad_reply",
        `screen answered ${rows.length} rows for ${wordforms.length} wordforms`,
      );
    }
    const build = typeof summary?.fstBuildId === "string" ? summary.fstBuildId : undefined;
    return { ok: true, value: { rows, status: readStatus(summary), ...(build ? { build } : {}) } };
  }
}

const tail = (stderr: string): string => {
  const t = stderr.trim();
  return t === "" ? "" : `: ${t.slice(-500)}`;
};

function readStatus(summary: Record<string, unknown> | undefined): QueryStatus {
  const q = (summary?.queries as Record<string, Record<string, unknown>> | undefined)?.[QUERY_NAME];
  const state = q?.status === "refused" || q?.status === "absent" ? q.status : "followed";
  const members = Array.isArray(q?.members)
    ? (q.members as Record<string, unknown>[]).map(
        (m): QueryMemberStatus => ({
          kind: String(m.kind),
          ...(typeof m.id === "string" ? { id: m.id } : {}),
          status: String(m.status),
          ...(typeof m.code === "string" ? { code: m.code } : {}),
          ...(typeof m.matched === "number" ? { matched: m.matched } : {}),
        }),
      )
    : [];
  return { state, ...(typeof q?.code === "string" ? { code: q.code } : {}), members };
}

export type { EngineError };

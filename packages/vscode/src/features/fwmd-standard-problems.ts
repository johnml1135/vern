// The standard's `check()` in Problems and in the live page (#319). A document open in the live editor is checked a
// moment after each edit, by `StandardChecker` on a worker thread; what vern's own Guide checks do not already report
// goes into a diagnostic collection of its own. The live page shows the document's diagnostics, so the same pass feeds
// the squiggles there and the Problems list.
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import * as vscode from "vscode";
import { StandardChecker, type StandardResult } from "./fwmd-standard-check.ts";
import type { StandardFinding } from "./fwmd-standard-findings.ts";
import { isLargeGuide } from "./guide-reader.ts";

/** Quiet time before a check: a large Guide waits longer, so typing in it never competes with the check. */
const QUIET_MS = 600;
const LARGE_QUIET_MS = 2_500;

const SEVERITY = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  info: vscode.DiagnosticSeverity.Information,
} as const;

/** One finding as a diagnostic of `document`: the exact token when `check()` gave its columns, else the whole line. */
export function toDiagnostic(f: StandardFinding, document: vscode.TextDocument): vscode.Diagnostic {
  const last = Math.max(0, document.lineCount - 1);
  const line = Math.min(Math.max(f.line - 1, 0), last);
  let range: vscode.Range;
  if (f.column !== undefined && f.endColumn !== undefined && f.endLine === undefined) {
    range = new vscode.Range(line, Math.max(f.column - 1, 0), line, Math.max(f.endColumn - 1, 0));
  } else {
    const end = Math.min(Math.max((f.endLine ?? f.line) - 1, line), last);
    range = new vscode.Range(line, 0, end, document.lineAt(end).text.length);
  }
  const d = new vscode.Diagnostic(range, f.message, SEVERITY[f.severity]);
  d.code = f.code;
  d.source = "markdown-it-fwmd";
  return d;
}

interface Watched {
  document: vscode.TextDocument;
  count: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** The document version the last published findings are for. */
  version: number;
  abort: AbortController | undefined;
}

export class StandardProblems implements vscode.Disposable {
  readonly #collection = vscode.languages.createDiagnosticCollection("vern-fwmd-standard");
  readonly #checker: StandardChecker;
  readonly #watched = new Map<string, Watched>();
  readonly #subs: vscode.Disposable[] = [];
  #told = false;
  /** Fires after each finished check, with the document it was for: tests wait on it. */
  readonly #done = new vscode.EventEmitter<{ uri: vscode.Uri; result: StandardResult }>();
  readonly onDidCheck = this.#done.event;

  constructor(extensionPath: string) {
    this.#checker = new StandardChecker(
      () => new Worker(join(extensionPath, "dist", "fwmd-check-worker.cjs")),
    );
    this.#subs.push(
      this.#collection,
      this.#done,
      vscode.workspace.onDidChangeTextDocument((e) => {
        const w = this.#watched.get(e.document.uri.toString());
        if (w && e.contentChanges.length > 0) this.#schedule(w);
      }),
    );
  }

  /** Checks `document` while a live editor shows it; dispose to let go (the last one clears its findings). */
  watch(document: vscode.TextDocument): vscode.Disposable {
    const key = document.uri.toString();
    let w = this.#watched.get(key);
    if (w) w.count++;
    else {
      w = { document, count: 1, timer: undefined, version: -1, abort: undefined };
      this.#watched.set(key, w);
      this.#schedule(w, 0);
    }
    return new vscode.Disposable(() => {
      const cur = this.#watched.get(key);
      if (!cur || --cur.count > 0) return;
      clearTimeout(cur.timer);
      cur.abort?.abort();
      this.#watched.delete(key);
      this.#checker.release(key);
      this.#collection.delete(document.uri);
    });
  }

  #schedule(w: Watched, quiet?: number): void {
    clearTimeout(w.timer);
    w.abort?.abort();
    const wait = quiet ?? (isLargeGuide(w.document.lineCount) ? LARGE_QUIET_MS : QUIET_MS);
    w.timer = setTimeout(() => void this.#run(w), wait);
  }

  async #run(w: Watched): Promise<void> {
    const doc = w.document;
    const version = doc.version;
    const abort = new AbortController();
    w.abort = abort;
    const result = await this.#checker.check(doc.getText(), abort.signal, doc.uri.toString());
    // A worker that fails is said once, with its message: no silent loss of the standard's findings.
    const failed = this.#checker.failures.at(-1);
    if (!result && failed !== undefined && !this.#told) {
      this.#told = true;
      void vscode.window.showWarningMessage(
        `Vern could not run the FWMD standard's checker: ${failed}`,
      );
    }
    // A newer edit or a closed editor ended this run: nothing is published for a text that is gone.
    if (!result || abort.signal.aborted || doc.version !== version) return;
    if (this.#watched.get(doc.uri.toString()) !== w) return;
    w.version = version;
    this.#collection.set(
      doc.uri,
      result.findings.map((f) => toDiagnostic(f, doc)),
    );
    this.#done.fire({ uri: doc.uri, result });
  }

  /** Test hook: what a run of the checker has lost to errors. */
  get failures(): readonly string[] {
    return this.#checker.failures;
  }

  dispose(): void {
    for (const w of this.#watched.values()) clearTimeout(w.timer);
    this.#watched.clear();
    this.#checker.dispose();
    for (const s of this.#subs) s.dispose();
  }
}

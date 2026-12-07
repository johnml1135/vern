import { type ChildProcessByStdio, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

// JSONL over stdio, per docs/formats/serve-protocol.md in PanGloss (pangloss.serve, schemaVersion 4).

export const SERVE_SCHEMA = "pangloss.serve";
export const SERVE_SCHEMA_VERSION = 4;

export interface ServeReady {
  type: "ready";
  schema: string;
  schemaVersion: number;
  loadMs: number;
  diagnostics: unknown[];
}

export interface ServeResult {
  id: string;
  type: "result";
  [key: string]: unknown;
}

export class ServeError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ServeError";
    this.code = code;
  }
}

export interface ServeClientOptions {
  command: string;
  args: string[];
  /** Milliseconds to wait for `ready`. Loading a large project takes 7-9 s. */
  readyTimeoutMs?: number;
  /** Milliseconds to wait for each request. */
  requestTimeoutMs?: number;
  /** Receives each stderr line (logs). */
  onLog?: (line: string) => void;
}

interface Job {
  id: string;
  line: string;
  resolve: (r: ServeResult) => void;
  reject: (e: Error) => void;
  timer?: NodeJS.Timeout;
}

type Child = ChildProcessByStdio<Writable, Readable, Readable>;

/**
 * One `pangloss serve` child. Serve is serial, so requests go out one at a time and stdin stays open
 * until every reply is in (serve abandons queued requests on EOF, PanGloss #896). If the child dies
 * or a request times out, every pending request fails with a ServeError and `start()` may be called
 * again.
 */
export class ServeClient {
  #child: Child | undefined;
  #gen = 0;
  #nextId = 1;
  #queue: Job[] = [];
  #inflight: Job | undefined;
  #idleWaiters: (() => void)[] = [];
  #exited: Error | undefined;
  #ready: ServeReady | undefined;
  #stderrTail: string[] = [];
  readonly #opts: ServeClientOptions;

  constructor(opts: ServeClientOptions) {
    this.#opts = opts;
  }

  get ready(): ServeReady | undefined {
    return this.#ready;
  }

  /** True while a child is running (after `start()`, until it exits or is disposed). */
  get alive(): boolean {
    return this.#child !== undefined && this.#exited === undefined;
  }

  /** Spawn the server and wait for `ready`. Rejects with ServeError on `fatal`, exit or timeout. */
  start(): Promise<ServeReady> {
    if (this.alive) return Promise.reject(new ServeError("already_started", "server is running"));
    const { command, args, readyTimeoutMs = 60_000, onLog } = this.#opts;
    const gen = ++this.#gen;
    this.#exited = undefined;
    this.#ready = undefined;
    this.#stderrTail = [];
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    this.#child = child;

    return new Promise<ServeReady>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new ServeError("ready_timeout", `no ready line within ${readyTimeoutMs} ms`));
        this.#fail(gen, new ServeError("ready_timeout", "server did not become ready"));
        child.kill();
      }, readyTimeoutMs);
      const settle =
        <T>(fn: (v: T) => void) =>
        (v: T) => {
          clearTimeout(timer);
          fn(v);
        };
      const onReady = settle(resolve);
      const onFatal = settle(reject);
      this.#onStartupFailure = onFatal;

      createInterface({ input: child.stdout }).on("line", (line) => {
        if (gen === this.#gen) this.#onLine(line, onReady, onFatal);
      });
      createInterface({ input: child.stderr }).on("line", (line) => {
        this.#stderrTail.push(line);
        if (this.#stderrTail.length > 5) this.#stderrTail.shift();
        onLog?.(line);
      });
      child.stdin.on("error", () => {
        // The close handler reports the failure.
      });
      child.on("error", (err) => this.#fail(gen, new ServeError("spawn_failed", err.message)));
      // `close`, not `exit`: stdout is drained first, so a `fatal` line wins over the exit.
      child.on("close", (code, signal) => {
        const tail = this.#stderrTail.length ? `: ${this.#stderrTail.join(" | ")}` : "";
        this.#fail(
          gen,
          new ServeError("exited", `server exited (code ${code}, signal ${signal})${tail}`),
        );
      });
    });
  }

  #onStartupFailure: (e: Error) => void = () => {};

  #onLine(line: string, onReady: (r: ServeReady) => void, onFatal: (e: Error) => void): void {
    if (line.trim() === "") return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      this.#opts.onLog?.(`unparseable protocol line: ${line}`);
      return;
    }
    switch (msg.type) {
      case "ready": {
        const ready = msg as unknown as ServeReady;
        if (ready.schema !== SERVE_SCHEMA || ready.schemaVersion !== SERVE_SCHEMA_VERSION) {
          onFatal(
            new ServeError(
              "schema_mismatch",
              `expected ${SERVE_SCHEMA} ${SERVE_SCHEMA_VERSION}, got ${ready.schema} ${ready.schemaVersion}`,
            ),
          );
          this.#child?.kill();
          return;
        }
        this.#ready = ready;
        onReady(ready);
        this.#pump();
        return;
      }
      case "fatal":
        onFatal(new ServeError(String(msg.code), String(msg.message)));
        return;
      case "result":
      case "error": {
        const job = this.#inflight;
        if (!job || job.id !== String(msg.id)) {
          this.#opts.onLog?.(`reply for unknown request: ${line.slice(0, 200)}`);
          return;
        }
        this.#finish(job);
        if (msg.type === "error") job.reject(new ServeError(String(msg.code), String(msg.message)));
        else job.resolve(msg as unknown as ServeResult);
        return;
      }
    }
  }

  #finish(job: Job): void {
    clearTimeout(job.timer);
    this.#inflight = undefined;
    this.#pump();
    if (!this.#inflight) {
      for (const w of this.#idleWaiters.splice(0)) w();
    }
  }

  /** Child gone or unusable: fail startup and every request, in flight or queued. */
  #fail(gen: number, err: Error): void {
    if (gen !== this.#gen || this.#exited) return;
    this.#exited = err;
    this.#onStartupFailure(err);
    const jobs = [...(this.#inflight ? [this.#inflight] : []), ...this.#queue];
    this.#inflight = undefined;
    this.#queue = [];
    for (const j of jobs) {
      clearTimeout(j.timer);
      j.reject(err);
    }
    for (const w of this.#idleWaiters.splice(0)) w();
  }

  #pump(): void {
    const child = this.#child;
    if (!child || this.#exited || !this.#ready || this.#inflight) return;
    const job = this.#queue.shift();
    if (!job) return;
    this.#inflight = job;
    const { requestTimeoutMs = 120_000 } = this.#opts;
    const gen = this.#gen;
    job.timer = setTimeout(() => {
      // Serve is serial and cannot cancel, so a stuck request means a stuck server.
      const err = new ServeError("request_timeout", `request ${job.id} timed out`);
      if (this.#inflight === job) {
        this.#inflight = undefined;
        job.reject(err);
      }
      this.#fail(gen, new ServeError("exited", "server killed after a request timed out"));
      child.kill();
    }, requestTimeoutMs);
    child.stdin.write(job.line);
  }

  /** Queue one request. Resolves with the `result` line, rejects with ServeError on `error`. */
  request(op: string, params: Record<string, unknown> = {}): Promise<ServeResult> {
    if (!this.#child) return Promise.reject(new ServeError("not_started", "server not started"));
    if (this.#exited) return Promise.reject(this.#exited);
    const id = String(this.#nextId++);
    return new Promise<ServeResult>((resolve, reject) => {
      this.#queue.push({ id, line: `${JSON.stringify({ id, op, ...params })}\n`, resolve, reject });
      this.#pump();
    });
  }

  /**
   * Drop queued requests, let the one in flight finish, then shut the server down. Stdin stays open
   * until that reply is in. Safe to call twice or before `start()`.
   */
  async dispose(): Promise<void> {
    const child = this.#child;
    if (!child || this.#exited) {
      this.#child = undefined;
      return;
    }
    const gone = new Promise<void>((resolve) => child.once("close", () => resolve()));
    const err = new ServeError("disposed", "engine disposed");
    for (const j of this.#queue.splice(0)) j.reject(err);
    if (this.#inflight) await new Promise<void>((resolve) => this.#idleWaiters.push(resolve));
    if (!this.#exited) {
      child.stdin.write(`${JSON.stringify({ id: "bye", op: "shutdown" })}\n`);
      child.stdin.end();
      const killer = setTimeout(() => child.kill(), 2000);
      await gone;
      clearTimeout(killer);
    }
    this.#child = undefined;
  }
}

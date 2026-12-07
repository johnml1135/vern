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

interface Pending {
  resolve: (r: ServeResult) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

export class ServeClient {
  #child: ChildProcessByStdio<Writable, Readable, Readable> | undefined;
  #nextId = 1;
  #pending = new Map<string, Pending>();
  #exited: Error | undefined;
  #ready: ServeReady | undefined;
  readonly #opts: ServeClientOptions;

  constructor(opts: ServeClientOptions) {
    this.#opts = opts;
  }

  get ready(): ServeReady | undefined {
    return this.#ready;
  }

  /** Spawn the server and wait for `ready`. Rejects with ServeError on `fatal`. */
  start(): Promise<ServeReady> {
    const { command, args, readyTimeoutMs = 60_000, onLog } = this.#opts;
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    this.#child = child;

    const startup = new Promise<ServeReady>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new ServeError("ready_timeout", `no ready line within ${readyTimeoutMs} ms`));
        child.kill();
      }, readyTimeoutMs);
      const settle =
        <T>(fn: (v: T) => void) =>
        (v: T) => {
          clearTimeout(timer);
          fn(v);
        };
      this.#onReady = settle(resolve);
      this.#onFatal = settle(reject);
    });

    createInterface({ input: child.stdout }).on("line", (line) => this.#onLine(line));
    if (onLog) createInterface({ input: child.stderr }).on("line", onLog);
    else child.stderr.resume();
    child.stdin.on("error", () => {
      // The exit handler reports the failure.
    });
    child.on("error", (err) => this.#onExit(new ServeError("spawn_failed", err.message)));
    child.on("exit", (code, signal) =>
      this.#onExit(new ServeError("exited", `server exited (code ${code}, signal ${signal})`)),
    );
    return startup;
  }

  #onReady: (r: ServeReady) => void = () => {};
  #onFatal: (e: Error) => void = () => {};

  #onLine(line: string): void {
    if (line.trim() === "") return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      this.#opts.onLog?.(`unparseable protocol line: ${line}`);
      return;
    }
    switch (msg.type) {
      case "ready":
        this.#ready = msg as unknown as ServeReady;
        if (
          this.#ready.schema !== SERVE_SCHEMA ||
          this.#ready.schemaVersion !== SERVE_SCHEMA_VERSION
        ) {
          this.#onFatal(
            new ServeError(
              "schema_mismatch",
              `expected ${SERVE_SCHEMA} ${SERVE_SCHEMA_VERSION}, got ${this.#ready.schema} ${this.#ready.schemaVersion}`,
            ),
          );
          this.#child?.kill();
          return;
        }
        this.#onReady(this.#ready);
        return;
      case "fatal":
        this.#onFatal(new ServeError(String(msg.code), String(msg.message)));
        return;
      case "result":
      case "error":
      case "bye": {
        const id = String(msg.id);
        const p = this.#pending.get(id);
        if (!p) return;
        this.#pending.delete(id);
        clearTimeout(p.timer);
        if (msg.type === "error") p.reject(new ServeError(String(msg.code), String(msg.message)));
        else p.resolve(msg as unknown as ServeResult);
        return;
      }
    }
  }

  #onExit(err: Error): void {
    if (this.#exited) return;
    this.#exited = err;
    this.#onFatal(err);
    for (const [id, p] of this.#pending) {
      clearTimeout(p.timer);
      p.reject(err);
      this.#pending.delete(id);
    }
  }

  /** Send one request. Resolves with the `result` line, rejects with ServeError on `error`. */
  request(op: string, params: Record<string, unknown> = {}): Promise<ServeResult> {
    const child = this.#child;
    if (!child || this.#exited) {
      return Promise.reject(this.#exited ?? new ServeError("not_started", "server not started"));
    }
    const id = String(this.#nextId++);
    const { requestTimeoutMs = 120_000 } = this.#opts;
    return new Promise<ServeResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new ServeError("request_timeout", `request ${id} timed out`));
      }, requestTimeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ id, op, ...params })}\n`);
    });
  }

  /** Ask the server to shut down; kills it if it does not exit. */
  async close(): Promise<void> {
    const child = this.#child;
    if (!child || this.#exited) return;
    const done = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    try {
      await this.request("shutdown");
    } catch {
      // Already gone or unresponsive; fall through to kill.
    }
    child.stdin.end();
    const killer = setTimeout(() => child.kill(), 2000);
    await done;
    clearTimeout(killer);
  }
}

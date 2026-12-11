import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";
import type { Resolution } from "./pangloss-resolve.ts";

// The one answer to "which PanGloss does Vern use, and which version is it": the resolution of
// `pangloss-resolve.ts` plus the version the binary itself reports. The Motif extension reads it
// through `VernApi.getPanGloss()`. No vscode import, so it is unit tested.

export type PanGlossSource = "override" | "bundled" | "cached" | "downloaded";

/** Why `getPanGloss()` rejected; stable, so a caller can switch on it. */
export type PanGlossReason =
  | "unsupported"
  | "download"
  | "hash-mismatch"
  | "write"
  | "version-unreadable"
  | "cancelled";

export interface PanGlossInfo {
  path: string;
  /** What `pangloss --version` printed (`0.39.29`), not the pin's tag. */
  version: string;
  source: PanGlossSource;
}

export class PanGlossError extends Error {
  readonly reason: PanGlossReason;
  constructor(reason: PanGlossReason, message: string) {
    super(message);
    this.name = "PanGlossError";
    this.reason = reason;
  }
}

/** A resolution, or the user dismissing the progress notification. */
export type Located = Resolution | { kind: "cancelled"; message: string };

const run = promisify(execFile);

/** Runs `<path> --version` and returns stdout. A seam for tests. */
export type RunVersion = (path: string) => Promise<string>;

const defaultRun: RunVersion = async (path) =>
  (await run(path, ["--version"], { timeout: 15_000, maxBuffer: 1024 * 1024 })).stdout;

/**
 * `pangloss 0.39.29` on the first line, optionally followed by a build suffix (`0.39.29+abc`,
 * `0.39.29 (abc)`); returns the semver. Anything else is not a PanGloss we can version-check.
 */
export function parseVersion(stdout: string): string | undefined {
  return /^pangloss (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\+\S*)?(?:\s.*)?$/.exec(
    stdout.split(/\r?\n/, 1)[0] ?? "",
  )?.[1];
}

export async function readPanglossVersion(
  path: string,
  runVersion: RunVersion = defaultRun,
): Promise<string> {
  let stdout: string;
  try {
    stdout = await runVersion(path);
  } catch (e) {
    throw new PanGlossError(
      "version-unreadable",
      `could not run "${path} --version": ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  const version = parseVersion(stdout);
  if (version === undefined) {
    throw new PanGlossError(
      "version-unreadable",
      `"${path} --version" did not print "pangloss <version>" (got ${JSON.stringify(stdout.slice(0, 80))}); is it a PanGloss binary?`,
    );
  }
  return version;
}

export interface LocatorDeps {
  /** Finds or downloads the binary. Called once at a time; see `resolution()`. */
  resolve(): Promise<Located>;
  runVersion?: RunVersion;
  /** The path changed or the override setting did. */
  onChange?(): void;
}

export class PanGlossLocator {
  readonly #deps: LocatorDeps;
  #inFlight: Promise<Located> | undefined;
  // Keyed by path, size and mtime: a binary replaced in place is read again.
  readonly #versions = new Map<string, string>();
  #lastPath: string | undefined;

  constructor(deps: LocatorDeps) {
    this.#deps = deps;
  }

  /** The resolution in flight, if any, else a new one: callers share one download. */
  resolution(): Promise<Located> {
    if (!this.#inFlight) {
      const p: Promise<Located> = this.#deps.resolve().then((r) => {
        // A resolution dropped by settingChanged() read the old setting; it must not move #lastPath.
        if (this.#inFlight === p) this.#noticePath(r.kind === "ready" ? r.path : undefined);
        return r;
      });
      const clear = () => {
        if (this.#inFlight === p) this.#inFlight = undefined;
      };
      p.then(clear, clear);
      this.#inFlight = p;
    }
    return this.#inFlight;
  }

  async get(): Promise<PanGlossInfo> {
    const r = await this.resolution();
    switch (r.kind) {
      case "ready":
        return { path: r.path, source: r.source, version: await this.#version(r.path) };
      case "unsupported":
        throw new PanGlossError("unsupported", r.message);
      case "failed":
        throw new PanGlossError(r.reason, r.message);
      case "cancelled":
        throw new PanGlossError("cancelled", r.message);
    }
  }

  /** `vern.pangloss.path` changed: tell listeners once; the resolution that follows does not tell them again. */
  settingChanged(): void {
    // A resolution already running read the old setting; the next caller starts one that reads the new.
    this.#inFlight = undefined;
    this.#lastPath = undefined;
    this.#deps.onChange?.();
  }

  #noticePath(path: string | undefined): void {
    if (path === undefined) return;
    const previous = this.#lastPath;
    this.#lastPath = path;
    if (previous !== undefined && previous !== path) this.#deps.onChange?.();
  }

  async #version(path: string): Promise<string> {
    const s = await stat(path).catch(() => undefined);
    const key = s ? `${path}\0${s.size}\0${s.mtimeMs}` : undefined;
    const known = key ? this.#versions.get(key) : undefined;
    if (known !== undefined) return known;
    const version = await readPanglossVersion(path, this.#deps.runVersion);
    if (key) this.#versions.set(key, version);
    return version;
  }
}

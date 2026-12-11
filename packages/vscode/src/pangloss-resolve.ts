import { createHash } from "node:crypto";
import { constants, createReadStream, createWriteStream, existsSync } from "node:fs";
import { access, chmod, mkdir, rename, stat, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

// Finds the pinned pangloss binary, or downloads it from the GitHub release into globalStorage
// (L16). The file is hashed while it streams to a temp name and only renamed into place, and made
// executable, once the sha256 matches the pin.

export interface PinAsset {
  name: string;
  sha256: string;
  size: number;
}

export interface Pin {
  schema: number;
  repo: string;
  tag: string;
  assets: Record<string, PinAsset>;
  serveSchema: string;
}

export function parsePin(json: string): Pin {
  const pin = JSON.parse(json) as Pin;
  if (pin.schema !== 1 || !pin.tag || !pin.assets) throw new Error("unsupported pangloss.pin.json");
  return pin;
}

export type Libc = "glibc" | "musl";

/**
 * The pin key (= the vsce target) for this machine. Alpine is musl Linux: VS Code installs the
 * `alpine-*` vsix there, and a glibc binary does not run on it, so `libc` picks `alpine-*` over
 * `linux-*`. 32-bit ARM exists only for glibc (`linux-armhf`, node's `arm`).
 */
export function platformKey(
  platform: string,
  arch: string,
  libc: Libc = "glibc",
): string | undefined {
  switch (platform) {
    case "win32":
      return arch === "x64" || arch === "arm64" ? `win32-${arch}` : undefined;
    case "darwin":
      return arch === "x64" || arch === "arm64" ? `darwin-${arch}` : undefined;
    case "linux":
      if (arch === "x64" || arch === "arm64")
        return `${libc === "musl" ? "alpine" : "linux"}-${arch}`;
      return arch === "arm" && libc === "glibc" ? "linux-armhf" : undefined;
    default:
      return undefined;
  }
}

/**
 * musl or glibc, from what the running Node reports: its diagnostic report header carries
 * `glibcVersionRuntime` only on glibc. Where the report is unavailable, Alpine's own marker file decides.
 * Only meaningful on Linux.
 */
export function detectLibc(
  report: () => { header?: { glibcVersionRuntime?: string } } | undefined = () =>
    process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined,
  alpineMarker: () => boolean = () => existsSync("/etc/alpine-release"),
): Libc {
  try {
    const header = report()?.header;
    if (header) return header.glibcVersionRuntime ? "glibc" : "musl";
  } catch {
    // fall through to the marker file
  }
  return alpineMarker() ? "musl" : "glibc";
}

export function cachePath(storageDir: string, pin: Pin, asset: PinAsset): string {
  return join(storageDir, "pangloss", pin.tag, asset.name);
}

export function downloadUrl(pin: Pin, asset: PinAsset): string {
  return `https://github.com/${pin.repo}/releases/download/${pin.tag}/${asset.name}`;
}

export function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    createReadStream(path)
      .on("data", (c) => h.update(c))
      .on("error", reject)
      .on("end", () => resolve(h.digest("hex")));
  });
}

export type Resolution =
  | { kind: "ready"; path: string; source: "override" | "bundled" | "cached" | "downloaded" }
  | { kind: "unsupported"; platform: string; arch: string; message: string }
  | { kind: "failed"; reason: "download" | "hash-mismatch" | "write"; message: string };

export interface ResolveInput {
  pin: Pin;
  platform: string;
  arch: string;
  /** Linux only: musl (Alpine) or glibc; default glibc. The host passes `detectLibc()`. */
  libc?: Libc;
  /** The extension's globalStorage directory. */
  storageDir: string;
  /** Folder of a vsix-bundled binary (`dist/bin`); used when the file is there and matches the pin. */
  bundledDir?: string;
  /** `vern.pangloss.path`; empty or undefined means none. Used as is, with no pin check. */
  override?: string;
  /** Injected in tests; defaults to the global `fetch`. */
  fetch?: typeof fetch;
  onProgress?: (receivedBytes: number, totalBytes: number) => void;
  /** Cancels the download, e.g. when the user dismisses the progress notification. */
  signal?: AbortSignal;
  /** Time to get response headers. Default 30 s. */
  connectTimeoutMs?: number;
  /** Longest gap between body chunks. Default 30 s. */
  idleTimeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

/** What is on disk for this platform, without touching the network. */
export type Inspection =
  | { kind: "override"; path: string }
  | { kind: "bundled"; path: string }
  | { kind: "cached"; path: string }
  | { kind: "needs-download"; path: string; url: string; asset: PinAsset }
  | { kind: "unsupported"; platform: string; arch: string }
  | { kind: "corrupt"; path: string; asset: PinAsset; expected: string; actual: string };

export async function inspectPangloss(input: ResolveInput): Promise<Inspection> {
  if (input.override) return { kind: "override", path: input.override };
  const key = platformKey(input.platform, input.arch, input.libc);
  const asset = key ? input.pin.assets[key] : undefined;
  if (!asset) return { kind: "unsupported", platform: input.platform, arch: input.arch };
  if (input.bundledDir) {
    const bundled = join(input.bundledDir, asset.name);
    // A bundled file that fails the hash is ignored; the download path below takes over.
    if ((await sha256File(bundled).catch(() => "")) === asset.sha256) {
      return { kind: "bundled", path: bundled };
    }
  }
  const path = cachePath(input.storageDir, input.pin, asset);
  if (
    !(await stat(path).then(
      () => true,
      () => false,
    ))
  ) {
    return { kind: "needs-download", path, url: downloadUrl(input.pin, asset), asset };
  }
  const actual = await sha256File(path);
  if (actual !== asset.sha256)
    return { kind: "corrupt", path, asset, expected: asset.sha256, actual };
  return { kind: "cached", path };
}

export async function resolvePangloss(input: ResolveInput): Promise<Resolution> {
  let found = await inspectPangloss(input);
  if (found.kind === "bundled" && !(await makeExecutable(found.path, input.platform))) {
    // Unpacking a vsix can drop the executable bit and chmod can fail (read-only install);
    // use the download path rather than end in EACCES at spawn time.
    found = await inspectPangloss({ ...input, bundledDir: undefined });
  }
  switch (found.kind) {
    case "override":
      return { kind: "ready", path: found.path, source: "override" };
    case "bundled":
      return { kind: "ready", path: found.path, source: "bundled" };
    case "cached":
      return { kind: "ready", path: found.path, source: "cached" };
    case "unsupported":
      return {
        kind: "unsupported",
        platform: found.platform,
        arch: found.arch,
        message: `Vern has no PanGloss build for ${found.platform}-${found.arch} (Windows x64 and arm64, Linux x64, arm64 and armhf, Alpine x64 and arm64, macOS x64 and arm64 only). Set vern.pangloss.path to use your own binary.`,
      };
    case "corrupt":
      // A truncated or edited cache entry: drop it and fetch it again.
      await unlink(found.path).catch(() => {});
      return download(input, found.asset, found.path);
    case "needs-download":
      return download(input, found.asset, found.path);
  }
}

async function makeExecutable(path: string, platform: string): Promise<boolean> {
  if (platform === "win32") return true;
  await chmod(path, 0o755).catch(() => {});
  return access(path, constants.X_OK).then(
    () => true,
    () => false,
  );
}

async function download(
  input: ResolveInput,
  asset: PinAsset,
  finalPath: string,
): Promise<Resolution> {
  const doFetch = input.fetch ?? fetch;
  const url = downloadUrl(input.pin, asset);
  const tmp = `${finalPath}.${process.pid}-${Date.now()}.partial`;
  // One controller aborts the request on user cancel, connect timeout or an idle body.
  const ctl = new AbortController();
  const onAbort = () => ctl.abort(input.signal?.reason);
  if (input.signal?.aborted) onAbort();
  else input.signal?.addEventListener("abort", onAbort, { once: true });
  const connectMs = input.connectTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  const idleMs = input.idleTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  let watchdog: NodeJS.Timeout | undefined;
  const arm = (ms: number, what: string) => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => ctl.abort(new Error(`${what} timed out after ${ms} ms`)), ms);
  };
  try {
    let res: Response;
    try {
      arm(connectMs, "connecting");
      res = await doFetch(url, { signal: ctl.signal });
    } catch (e) {
      return failed("download", `could not reach ${url}: ${msg(e)}`);
    }
    if (!res.ok || !res.body) {
      return failed("download", `${url} answered HTTP ${res.status}`);
    }
    await mkdir(dirname(finalPath), { recursive: true });
    const hash = createHash("sha256");
    let received = 0;
    const total = Number(res.headers.get("content-length")) || asset.size;
    try {
      await pipeline(
        Readable.fromWeb(res.body as import("node:stream/web").ReadableStream<Uint8Array>),
        async function* (chunks: AsyncIterable<Buffer>) {
          for await (const c of chunks) {
            arm(idleMs, "the download");
            hash.update(c);
            received += c.length;
            // The pin knows the size; a longer body is wrong, so stop before filling the disk.
            if (received > asset.size) {
              throw new Error(`more than the pinned ${asset.size} bytes arrived`);
            }
            input.onProgress?.(received, total);
            yield c;
          }
        },
        createWriteStream(tmp, { mode: 0o600 }),
      );
    } catch (e) {
      return failed("download", `download of ${url} failed: ${msg(e)}`);
    }
    const actual = hash.digest("hex");
    if (actual !== asset.sha256) {
      return failed(
        "hash-mismatch",
        `${asset.name} from ${url} has sha256 ${actual}, but the pin expects ${asset.sha256}; not installed.`,
      );
    }
    try {
      if (input.platform !== "win32") await chmod(tmp, 0o755);
      await rename(tmp, finalPath);
    } catch (e) {
      return failed("write", `could not install ${finalPath}: ${msg(e)}`);
    }
    return { kind: "ready", path: finalPath, source: "downloaded" };
  } finally {
    clearTimeout(watchdog);
    input.signal?.removeEventListener("abort", onAbort);
    ctl.abort(); // frees the connection on every exit
    await unlink(tmp).catch(() => {});
  }
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const failed = (reason: "download" | "hash-mismatch" | "write", message: string): Resolution => ({
  kind: "failed",
  reason,
  message,
});

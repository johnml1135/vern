import { createHash, randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, unlink } from "node:fs/promises";
import { isIP } from "node:net";
import { isAbsolute, join, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { EngineError, Result } from "./types.ts";

/**
 * The host's side of a text policy's `[pack] { url, sha256 }`: PanGloss never fetches, so a host that wants the `.pgpack`
 * downloads it. This is the one place that does, and it is default-deny: a workspace's text policy is untrusted
 * input and must never make Vern fetch from an arbitrary server.
 *
 * - The URL is HTTPS with no credentials, no `..`, no backslash in its path, and not a literal private, loopback or
 *   link-local address or `localhost`. A redirect may only go to the host already approved or to `*.githubusercontent.com`
 *   (where GitHub release downloads land); any other redirect host is put to `trust` as its own question.
 * - `sha256` is required (64 hex digits) and the bytes must match it, whoever sent them: a mismatch deletes the download.
 * - The URL's origin is trusted without asking only when it is on `allow` (by default `https://github.com/sillsdev/`);
 *   any other HTTPS URL is fetched only if `trust` says yes for that URL and hash, once, for this call.
 * - Bytes go to a temp file in `dir`, are checked, then renamed to `<sha256>.pgpack`: a half download is never a pack.
 *   The file name comes from the hash, never from the URL.
 */
export const PACK_ALLOWLIST: readonly string[] = ["https://github.com/sillsdev/"];

/** The largest pack taken, 512 MiB: a policy cannot fill a disk. */
export const MAX_PACK_BYTES = 512 * 1024 * 1024;

const MAX_REDIRECTS = 5;

/** A stalled server must not hang a caller: the whole download is abandoned after this (a caller's `signal` also applies). */
export const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

export interface PackDownloadOptions {
  url: string;
  /** The hash the bytes must have, 64 hex digits; a missing or malformed one is refused before any request. */
  sha256: string | undefined;
  /** The cache folder, absolute; never a FieldWorks projects folder. Made if missing. */
  dir: string;
  /** Asked once for an HTTPS URL not on `allow`; absent means no. The host shows the URL and hash and may remember the answer. */
  trust?: (ask: { url: string; host: string; sha256: string }) => Promise<boolean>;
  /** URL prefixes trusted without asking (origin and path, HTTPS). Default `PACK_ALLOWLIST`. */
  allow?: readonly string[];
  /** Seam for tests; default the global `fetch`. */
  fetch?: typeof fetch;
  maxBytes?: number;
  signal?: AbortSignal;
  /** Abandons the whole download after this long; default `DEFAULT_TIMEOUT_MS`. */
  timeoutMs?: number;
}

export interface DownloadedPack {
  /** `<dir>/<sha256>.pgpack`. */
  path: string;
  sha256: string;
  bytes: number;
  /** The file was already there with this hash: nothing was asked and nothing fetched. */
  cached: boolean;
  /** Why the URL was allowed: on the allowlist, or the person said yes. */
  trusted: "allowlist" | "user" | "cached";
}

const refuse = (
  reason: string,
  message: string,
  code = "bad_request",
): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code, message: `pack download: ${message}`, reason },
});

const isFieldWorksProjects = (dir: string): boolean =>
  /[\\/]SIL[\\/]FieldWorks[\\/]Projects([\\/]|$)/i.test(dir);

/** True for a literal loopback, private, link-local or unspecified address, or `localhost`: never fetched. */
function isPrivateHost(hostname: string): boolean {
  const h = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  const kind = isIP(h);
  if (kind === 4) {
    const [a = 0, b = 0] = h.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  if (kind === 6) {
    // An IPv4-mapped address (::ffff:a.b.c.d, which URL prints as ::ffff:7f00:1) is judged by its IPv4 part.
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
    if (mapped) {
      const hi = Number.parseInt(mapped[1] as string, 16);
      const lo = Number.parseInt(mapped[2] as string, 16);
      return isPrivateHost(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return h === "::" || h === "::1" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h);
  }
  return false;
}

/** The URL after the checks that need no network, or the refusal. */
function checkUrl(raw: string): { ok: true; url: URL } | { ok: false; error: EngineError } {
  // Looked for before parsing: `new URL` would resolve a `..` away and hide it. Only the path is looked at: a signed
  // CDN URL may carry `%2e` or `%5c` in its query.
  const rest = raw.replace(/^https?:\/\/[^/?#]*/i, "");
  const path = rest.split(/[?#]/, 1)[0] ?? "";
  if (raw.includes("\\") || /(^|\/)\.\.?(\/|$)|%2e|%5c|%00/i.test(path))
    return refuse("path_traversal", "the URL has a dot segment, a backslash or an encoded one");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return refuse("url", "the URL is not valid");
  }
  if (url.protocol !== "https:") return refuse("insecure_url", "only HTTPS URLs are fetched");
  if (url.username || url.password) return refuse("url", "the URL carries credentials");
  if (isPrivateHost(url.hostname))
    return refuse("private_address", "the URL points at this machine or a private network");
  return { ok: true, url };
}

/** Where a redirect may go without a new question: the host already approved, or GitHub's download hosts. */
const redirectOk = (url: URL, approvedHost: string): boolean =>
  url.host === approvedHost || url.hostname.toLowerCase().endsWith(".githubusercontent.com");

function allowed(url: URL, allow: readonly string[]): boolean {
  return allow.some((prefix) => {
    let p: URL;
    try {
      p = new URL(prefix);
    } catch {
      return false;
    }
    return (
      p.protocol === "https:" &&
      url.host === p.host &&
      url.pathname.startsWith(p.pathname.endsWith("/") ? p.pathname : `${p.pathname}/`)
    );
  });
}

async function hashOf(path: string): Promise<string | undefined> {
  try {
    return createHash("sha256")
      .update(await readFile(path))
      .digest("hex");
  } catch {
    return undefined;
  }
}

/** Downloads a `[pack]` safely; see the module comment for what is refused. Never throws. */
export async function downloadPack(opts: PackDownloadOptions): Promise<Result<DownloadedPack>> {
  const sha = opts.sha256?.trim().toLowerCase();
  if (!sha) return refuse("missing_sha256", "the policy gives no sha256, which is required");
  if (!/^[0-9a-f]{64}$/.test(sha)) return refuse("sha256", "sha256 must be 64 hex digits");
  const first = checkUrl(opts.url);
  if (!first.ok) return first;
  if (!isAbsolute(opts.dir) || isFieldWorksProjects(opts.dir))
    return refuse(
      "destination",
      "the cache folder must be an absolute path outside the FieldWorks projects",
    );
  const dir = resolve(opts.dir);
  // The name is 64 hex digits and `.pgpack`, so it cannot leave `dir` whatever `dir` is.
  const dest = join(dir, `${sha}.pgpack`);

  // Already here with the right bytes: no question to ask, nothing to fetch.
  if ((await hashOf(dest)) === sha)
    return {
      ok: true,
      value: {
        path: dest,
        sha256: sha,
        bytes: await sizeOf(dest),
        cached: true,
        trusted: "cached",
      },
    };

  const askTrust = async (url: URL): Promise<boolean> =>
    opts.trust ? await opts.trust({ url: url.href, host: url.host, sha256: sha }) : false;
  const untrusted = (url: URL) =>
    refuse(
      "untrusted",
      `${url.host} is not a trusted source and was not approved`,
      "untrusted_source",
    );
  const allow = opts.allow ?? PACK_ALLOWLIST;
  let trusted: "allowlist" | "user" = "allowlist";
  if (!allowed(first.url, allow)) {
    if (!(await askTrust(first.url))) return untrusted(first.url);
    trusted = "user";
  }

  const get = opts.fetch ?? fetch;
  const maxBytes = opts.maxBytes ?? MAX_PACK_BYTES;
  const signal = AbortSignal.any([
    AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    ...(opts.signal ? [opts.signal] : []),
  ]);
  let tmp: string | undefined;
  try {
    await mkdir(dir, { recursive: true });
    let url = first.url;
    let approvedHost = first.url.host;
    let res: Response | undefined;
    for (let hops = 0; ; hops++) {
      res = await get(url.href, { redirect: "manual", signal });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        if (hops >= MAX_REDIRECTS) {
          await res.body?.cancel();
          return refuse("redirects", "too many redirects", "pack_download_failed");
        }
        const next = checkUrl(new URL(res.headers.get("location") as string, url).href);
        if (!next.ok) {
          await res.body?.cancel();
          return next;
        }
        if (!redirectOk(next.url, approvedHost)) {
          // Another host than the one approved: its own question, whatever the allowlist said for the first.
          if (!allowed(next.url, allow) && !(await askTrust(next.url))) {
            await res.body?.cancel();
            return untrusted(next.url);
          }
          approvedHost = next.url.host;
          trusted = trusted === "allowlist" && allowed(next.url, allow) ? "allowlist" : "user";
        }
        await res.body?.cancel();
        url = next.url;
        continue;
      }
      break;
    }
    if (res.status !== 200 || !res.body) {
      await res.body?.cancel();
      return refuse("http_status", `the server answered ${res.status}`, "pack_download_failed");
    }
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body.cancel();
      return refuse(
        "too_large",
        `the pack is larger than ${maxBytes} bytes`,
        "pack_download_failed",
      );
    }

    tmp = join(dir, `.${sha}.${randomBytes(6).toString("hex")}.tmp`);
    const hash = createHash("sha256");
    let bytes = 0;
    let tooLarge = false;
    const count = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        bytes += chunk.byteLength;
        if (bytes > maxBytes) {
          tooLarge = true;
          cb(new Error("too large"));
          return;
        }
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    try {
      // pipeline closes (and waits for) every stream on success or error, so the temp file is never open when it is unlinked
      // and a write error (EACCES, ENOSPC) is an error value here, never an uncaught exception or a hang.
      await pipeline(
        Readable.fromWeb(res.body as never),
        count,
        createWriteStream(tmp, { flags: "wx" }),
        { signal },
      );
    } catch (e) {
      if (tooLarge)
        return refuse(
          "too_large",
          `the pack is larger than ${maxBytes} bytes`,
          "pack_download_failed",
        );
      throw e;
    }
    const got = hash.digest("hex");
    if (got !== sha)
      return refuse(
        "sha256_mismatch",
        `the download has sha256 ${got}, not the pinned ${sha}`,
        "pack_hash_mismatch",
      );
    await rename(tmp, dest);
    tmp = undefined;
    return { ok: true, value: { path: dest, sha256: sha, bytes, cached: false, trusted } };
  } catch (e) {
    return refuse("download", (e as Error).message, "pack_download_failed");
  } finally {
    if (tmp) await unlink(tmp).catch(() => undefined);
  }
}

async function sizeOf(path: string): Promise<number> {
  return (await readFile(path)).byteLength;
}

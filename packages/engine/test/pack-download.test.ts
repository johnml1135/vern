import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadPack, PACK_ALLOWLIST } from "../src/index.ts";

const bytes = Buffer.from("pretend this is a .pgpack container");
const sha = createHash("sha256").update(bytes).digest("hex");
const GOOD = "https://github.com/sillsdev/PanGloss/releases/download/v0.48.0/xx.pgpack";
const OTHER = "https://example.org/packs/xx.pgpack";

const dirs: string[] = [];
const cache = () => {
  const d = mkdtempSync(join(tmpdir(), "vern-pack-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A fetch that answers each URL from a table (a body, or a redirect), and remembers what it was asked. */
function server(table: Record<string, Buffer | { redirect: string } | number>) {
  const asked: string[] = [];
  const fetcher = vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    asked.push(u);
    const hit = table[u];
    if (hit === undefined) return new Response("nope", { status: 404 });
    if (typeof hit === "number") return new Response("err", { status: hit });
    if ("redirect" in hit)
      return new Response(null, { status: 302, headers: { location: hit.redirect } });
    return new Response(new Uint8Array(hit), {
      status: 200,
      headers: { "content-length": String(hit.length) },
    });
  }) as unknown as typeof fetch;
  return { fetcher, asked };
}

describe("downloadPack", () => {
  it("fetches from the sillsdev allowlist without asking, verifies the hash and renames the temp file into place", async () => {
    const dir = cache();
    const { fetcher, asked } = server({ [GOOD]: bytes });
    const trust = vi.fn(async () => true);
    const r = await downloadPack({ url: GOOD, sha256: sha, dir, fetch: fetcher, trust });
    expect(r).toMatchObject({
      ok: true,
      value: { sha256: sha, bytes: bytes.length, cached: false, trusted: "allowlist" },
    });
    expect(trust).not.toHaveBeenCalled();
    expect(asked).toEqual([GOOD]);
    const path = join(dir, `${sha}.pgpack`);
    expect(r.ok && r.value.path).toBe(path);
    expect(readFileSync(path)).toEqual(bytes);
    // Nothing but the pack is left: the temp file was renamed away.
    expect(readdirSync(dir)).toEqual([`${sha}.pgpack`]);
  });

  it("accepts an upper-case sha256 and takes the file name from the hash, never from the URL", async () => {
    const dir = cache();
    const { fetcher } = server({ [GOOD]: bytes });
    const r = await downloadPack({ url: GOOD, sha256: sha.toUpperCase(), dir, fetch: fetcher });
    expect(r.ok && r.value.path).toBe(join(dir, `${sha}.pgpack`));
  });

  it("is default-deny for any other source: no callback, or a no, fetches nothing", async () => {
    const dir = cache();
    const { fetcher, asked } = server({ [OTHER]: bytes });
    expect(await downloadPack({ url: OTHER, sha256: sha, dir, fetch: fetcher })).toMatchObject({
      ok: false,
      error: { code: "untrusted_source", reason: "untrusted" },
    });
    const no = vi.fn(async () => false);
    expect(
      await downloadPack({ url: OTHER, sha256: sha, dir, fetch: fetcher, trust: no }),
    ).toMatchObject({
      ok: false,
      error: { code: "untrusted_source" },
    });
    expect(no).toHaveBeenCalledWith({ url: OTHER, host: "example.org", sha256: sha });
    expect(asked).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("fetches another HTTPS source only when the person says yes, for that URL and hash", async () => {
    const dir = cache();
    const { fetcher, asked } = server({ [OTHER]: bytes });
    const yes = vi.fn(async () => true);
    const r = await downloadPack({ url: OTHER, sha256: sha, dir, fetch: fetcher, trust: yes });
    expect(r).toMatchObject({ ok: true, value: { trusted: "user" } });
    expect(yes).toHaveBeenCalledTimes(1);
    expect(asked).toEqual([OTHER]);
  });

  it("does not take lookalike hosts or paths for the allowlist", async () => {
    const dir = cache();
    const { fetcher, asked } = server({});
    for (const url of [
      "https://github.com/sillsdev-evil/x/y.pgpack",
      "https://github.com.evil.example/sillsdev/x.pgpack",
      "https://github.com/other/sillsdev/x.pgpack",
      "https://raw.githubusercontent.com/sillsdev/PanGloss/main/x.pgpack",
      "https://github.com:8443/sillsdev/x.pgpack",
    ])
      expect(await downloadPack({ url, sha256: sha, dir, fetch: fetcher }), url).toMatchObject({
        ok: false,
        error: { code: "untrusted_source" },
      });
    expect(asked).toEqual([]);
    expect(PACK_ALLOWLIST).toEqual(["https://github.com/sillsdev/"]);
  });

  it("refuses HTTP and other schemes, credentials, before any question or request", async () => {
    const dir = cache();
    const { fetcher, asked } = server({});
    const trust = vi.fn(async () => true);
    for (const [url, reason] of [
      ["http://github.com/sillsdev/PanGloss/x.pgpack", "insecure_url"],
      ["ftp://github.com/sillsdev/x.pgpack", "insecure_url"],
      ["file:///etc/passwd", "insecure_url"],
      ["https://user:pw@github.com/sillsdev/x.pgpack", "url"],
      ["not a url", "url"],
      ["", "url"],
    ] as const)
      expect(
        await downloadPack({ url, sha256: sha, dir, fetch: fetcher, trust }),
        url,
      ).toMatchObject({
        ok: false,
        error: { code: "bad_request", reason },
      });
    expect(trust).not.toHaveBeenCalled();
    expect(asked).toEqual([]);
  });

  it("refuses a missing or malformed sha256", async () => {
    const dir = cache();
    const { fetcher, asked } = server({ [GOOD]: bytes });
    for (const [bad, reason] of [
      [undefined, "missing_sha256"],
      ["", "missing_sha256"],
      ["   ", "missing_sha256"],
      ["abc123", "sha256"],
      [`${sha}0`, "sha256"],
      [`${"g".repeat(64)}`, "sha256"],
      [`../${sha.slice(3)}`, "sha256"],
    ] as const)
      expect(
        await downloadPack({ url: GOOD, sha256: bad, dir, fetch: fetcher }),
        String(bad),
      ).toMatchObject({
        ok: false,
        error: { code: "bad_request", reason },
      });
    expect(asked).toEqual([]);
  });

  it("refuses path traversal in the URL, plain or encoded", async () => {
    const dir = cache();
    const { fetcher, asked } = server({});
    for (const url of [
      "https://github.com/sillsdev/../evil/x.pgpack",
      "https://github.com/sillsdev/a/%2e%2e/%2e%2e/evil.pgpack",
      "https://github.com/sillsdev/a/%2E%2E/evil.pgpack",
      "https://github.com/sillsdev/a\\..\\b.pgpack",
      "https://github.com/sillsdev/x.pgpack/..",
      "https://github.com/sillsdev/./x.pgpack",
    ])
      expect(await downloadPack({ url, sha256: sha, dir, fetch: fetcher }), url).toMatchObject({
        ok: false,
        error: { code: "bad_request", reason: "path_traversal" },
      });
    expect(asked).toEqual([]);
  });

  it("refuses a cache folder that is relative or inside the FieldWorks projects", async () => {
    const { fetcher, asked } = server({ [GOOD]: bytes });
    for (const dir of [
      "relative/dir",
      "/mnt/c/ProgramData/SIL/FieldWorks/Projects/x",
      "C:\\ProgramData\\SIL\\FieldWorks\\Projects",
    ])
      expect(
        await downloadPack({ url: GOOD, sha256: sha, dir, fetch: fetcher }),
        dir,
      ).toMatchObject({
        ok: false,
        error: { reason: "destination" },
      });
    expect(asked).toEqual([]);
  });

  it("deletes a download whose bytes do not match the pinned hash, and leaves no pack or temp file", async () => {
    const dir = cache();
    const { fetcher } = server({ [GOOD]: Buffer.from("something else entirely") });
    const r = await downloadPack({ url: GOOD, sha256: sha, dir, fetch: fetcher });
    expect(r).toMatchObject({
      ok: false,
      error: { code: "pack_hash_mismatch", reason: "sha256_mismatch" },
    });
    expect(readdirSync(dir)).toEqual([]);
  });

  it("never replaces a good pack with a bad download", async () => {
    const dir = cache();
    const first = await downloadPack({
      url: GOOD,
      sha256: sha,
      dir,
      fetch: server({ [GOOD]: bytes }).fetcher,
    });
    expect(first.ok).toBe(true);
    const path = join(dir, `${sha}.pgpack`);
    // Corrupt the cached copy: it no longer matches, so it is fetched again; a bad answer leaves it as it was.
    writeFileSync(path, "corrupt");
    const bad = await downloadPack({
      url: GOOD,
      sha256: sha,
      dir,
      fetch: server({ [GOOD]: Buffer.from("wrong") }).fetcher,
    });
    expect(bad).toMatchObject({ ok: false, error: { code: "pack_hash_mismatch" } });
    expect(readFileSync(path, "utf8")).toBe("corrupt");
    expect(readdirSync(dir)).toEqual([`${sha}.pgpack`]);
  });

  it("uses a cached pack with the right hash without asking or fetching", async () => {
    const dir = cache();
    writeFileSync(join(dir, `${sha}.pgpack`), bytes);
    const { fetcher, asked } = server({});
    const trust = vi.fn(async () => true);
    const r = await downloadPack({ url: OTHER, sha256: sha, dir, fetch: fetcher, trust });
    expect(r).toMatchObject({ ok: true, value: { cached: true, trusted: "cached" } });
    expect(trust).not.toHaveBeenCalled();
    expect(asked).toEqual([]);
  });

  it("follows HTTPS redirects (GitHub release assets) and refuses one to HTTP or too many", async () => {
    const dir = cache();
    const CDN = "https://objects.githubusercontent.com/asset/xx.pgpack";
    const ok = server({ [GOOD]: { redirect: CDN }, [CDN]: bytes });
    expect(await downloadPack({ url: GOOD, sha256: sha, dir, fetch: ok.fetcher })).toMatchObject({
      ok: true,
    });
    expect(ok.asked).toEqual([GOOD, CDN]);

    const down = server({ [GOOD]: { redirect: "http://objects.githubusercontent.com/x.pgpack" } });
    expect(
      await downloadPack({ url: GOOD, sha256: sha, dir: cache(), fetch: down.fetcher }),
    ).toMatchObject({
      ok: false,
      error: { reason: "insecure_url" },
    });
    expect(down.asked).toEqual([GOOD]);

    const loop = server({ [GOOD]: { redirect: GOOD } });
    expect(
      await downloadPack({ url: GOOD, sha256: sha, dir: cache(), fetch: loop.fetcher }),
    ).toMatchObject({
      ok: false,
      error: { code: "pack_download_failed", reason: "redirects" },
    });
  });

  it("fails cleanly on a server error, a network error and a pack over the size cap", async () => {
    const dir = cache();
    expect(
      await downloadPack({ url: GOOD, sha256: sha, dir, fetch: server({ [GOOD]: 503 }).fetcher }),
    ).toMatchObject({
      ok: false,
      error: { code: "pack_download_failed", reason: "http_status" },
    });
    const boom = (async () => {
      throw new Error("ECONNRESET");
    }) as unknown as typeof fetch;
    expect(await downloadPack({ url: GOOD, sha256: sha, dir, fetch: boom })).toMatchObject({
      ok: false,
      error: { code: "pack_download_failed", message: expect.stringContaining("ECONNRESET") },
    });
    expect(
      await downloadPack({
        url: GOOD,
        sha256: sha,
        dir,
        maxBytes: 4,
        fetch: server({ [GOOD]: bytes }).fetcher,
      }),
    ).toMatchObject({ ok: false, error: { reason: "too_large" } });
    expect(readdirSync(dir)).toEqual([]);
  });

  it("makes the cache folder when it is missing", async () => {
    const dir = join(cache(), "nested", "packs");
    expect(existsSync(dir)).toBe(false);
    const r = await downloadPack({
      url: GOOD,
      sha256: sha,
      dir,
      fetch: server({ [GOOD]: bytes }).fetcher,
    });
    expect(r.ok).toBe(true);
    mkdirSync(dir, { recursive: true });
    expect(readdirSync(dir)).toEqual([`${sha}.pgpack`]);
  });

  it("asks the person again for a redirect to another host, and fetches nothing from it on a no", async () => {
    const EVIL = "https://evil.example/x.pgpack";
    const t = server({ [GOOD]: { redirect: EVIL }, [EVIL]: bytes });
    const no = vi.fn(async () => false);
    expect(
      await downloadPack({ url: GOOD, sha256: sha, dir: cache(), fetch: t.fetcher, trust: no }),
    ).toMatchObject({ ok: false, error: { code: "untrusted_source" } });
    expect(no).toHaveBeenCalledWith({ url: EVIL, host: "evil.example", sha256: sha });
    expect(t.asked).toEqual([GOOD]);

    const yes = vi.fn(async () => true);
    const t2 = server({ [GOOD]: { redirect: EVIL }, [EVIL]: bytes });
    expect(
      await downloadPack({ url: GOOD, sha256: sha, dir: cache(), fetch: t2.fetcher, trust: yes }),
    ).toMatchObject({ ok: true, value: { trusted: "user" } });
    expect(t2.asked).toEqual([GOOD, EVIL]);
  });

  it("lets a redirect stay on the approved host without a second question", async () => {
    const T = "https://example.org/a.pgpack";
    const t = server({ [OTHER]: { redirect: T }, [T]: bytes });
    const yes = vi.fn(async () => true);
    const r = await downloadPack({
      url: OTHER,
      sha256: sha,
      dir: cache(),
      fetch: t.fetcher,
      trust: yes,
    });
    expect(r.ok).toBe(true);
    expect(yes).toHaveBeenCalledTimes(1);
  });

  it("refuses literal private, loopback and link-local addresses and localhost, first hop or redirect", async () => {
    const trust = vi.fn(async () => true);
    for (const host of [
      "127.0.0.1",
      "10.0.0.5:8443",
      "172.16.0.1",
      "172.31.255.1",
      "192.168.1.1",
      "169.254.169.254",
      "0.0.0.0",
      "[::1]",
      "[fc00::1]",
      "[fd12::1]",
      "[fe80::1]",
      "[::ffff:127.0.0.1]",
      "localhost:9",
      "app.localhost",
    ]) {
      const url = `https://${host}/x.pgpack`;
      const direct = server({ [url]: bytes });
      expect(
        await downloadPack({ url, sha256: sha, dir: cache(), fetch: direct.fetcher, trust }),
        host,
      ).toMatchObject({ ok: false, error: { reason: "private_address" } });
      expect(direct.asked).toEqual([]);
      const viaRedirect = server({ [GOOD]: { redirect: url }, [url]: bytes });
      expect(
        await downloadPack({
          url: GOOD,
          sha256: sha,
          dir: cache(),
          fetch: viaRedirect.fetcher,
          trust,
        }),
        host,
      ).toMatchObject({ ok: false, error: { reason: "private_address" } });
      expect(viaRedirect.asked).toEqual([GOOD]);
    }
    expect(trust).not.toHaveBeenCalled();
    // Public neighbours of the private ranges are fine.
    const ok = server({ "https://172.32.0.1/x.pgpack": bytes });
    expect(
      await downloadPack({
        url: "https://172.32.0.1/x.pgpack",
        sha256: sha,
        dir: cache(),
        fetch: ok.fetcher,
        trust,
      }),
    ).toMatchObject({ ok: true });
  });

  it("accepts an encoded dot in a signed redirect's query string, and still refuses one in the path", async () => {
    const SIGNED = `https://release-assets.githubusercontent.com/a/xx.pgpack?rscd=attachment%3B+filename%3Dxx%2Epgpack&sig=a%2Fb`;
    const t = server({ [GOOD]: { redirect: SIGNED }, [SIGNED]: bytes });
    expect(
      await downloadPack({ url: GOOD, sha256: sha, dir: cache(), fetch: t.fetcher }),
    ).toMatchObject({ ok: true });
    const bad = "https://release-assets.githubusercontent.com/a%2e%2e/xx.pgpack";
    const t2 = server({ [GOOD]: { redirect: bad } });
    expect(
      await downloadPack({ url: GOOD, sha256: sha, dir: cache(), fetch: t2.fetcher }),
    ).toMatchObject({ ok: false, error: { reason: "path_traversal" } });
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "returns an error, neither throwing nor hanging, when the cache folder cannot be written",
    async () => {
      const dir = cache();
      chmodSync(dir, 0o555);
      try {
        const r = await downloadPack({
          url: GOOD,
          sha256: sha,
          dir,
          fetch: server({ [GOOD]: bytes }).fetcher,
          timeoutMs: 5000,
        });
        expect(r).toMatchObject({ ok: false, error: { code: "pack_download_failed" } });
      } finally {
        chmodSync(dir, 0o755);
      }
    },
  );

  it("abandons a server that stalls after the timeout", async () => {
    const stall = (async (_u: unknown, init?: RequestInit) =>
      new Promise((_ok, bad) => {
        init?.signal?.addEventListener("abort", () => bad(new Error("aborted")));
      })) as unknown as typeof fetch;
    const r = await downloadPack({
      url: GOOD,
      sha256: sha,
      dir: cache(),
      fetch: stall,
      timeoutMs: 50,
    });
    expect(r).toMatchObject({ ok: false, error: { code: "pack_download_failed" } });
  });
});

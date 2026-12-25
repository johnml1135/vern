// Downloads the pinned PanGloss binary for one platform key into packages/vscode/dist/bin and
// checks its sha256 against pangloss.pin.json, then does the same for PanGloss's LICENSE and
// THIRD_PARTY_NOTICES.md at the pinned tag (into dist/pangloss-notices, shipped in the vsix because the
// binary is redistributed). Used by the release workflow before `vsce package`.
// Usage: node scripts/fetch-pangloss.mjs <a key of pangloss.pin.json assets: win32-x64, win32-arm64, linux-x64, linux-arm64, darwin-x64, darwin-arm64>
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RETRY_ATTEMPTS = 4;
const RETRY_BASE_MS = 1000;

const isRetryableStatus = (status) => status === 429 || (status >= 500 && status < 600);

/**
 * Fetches `url`, retrying transient HTTP 5xx, HTTP 429, and network errors with exponential backoff
 * (1s, 2s, 4s by default across 4 attempts). Fails fast on other HTTP statuses such as 404.
 */
export async function fetchWithRetry(url, opts = {}) {
  const {
    attempts = RETRY_ATTEMPTS,
    baseDelayMs = RETRY_BASE_MS,
    fetchImpl = fetch,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    warn = console.warn,
  } = opts;
  for (let n = 1; ; n++) {
    let res;
    try {
      res = await fetchImpl(url);
    } catch (e) {
      if (n >= attempts) throw e;
      const delay = baseDelayMs * 2 ** (n - 1);
      const message = e instanceof Error ? e.message : String(e);
      warn(`${url} failed (${message}); retrying in ${delay}ms (attempt ${n + 1} of ${attempts})`);
      await sleep(delay);
      continue;
    }
    if (res.ok || !isRetryableStatus(res.status) || n >= attempts) return res;
    // Drain/cancel the unread error body before retrying so undici does not hold sockets open.
    await res.body?.cancel().catch(() => {});
    const delay = baseDelayMs * 2 ** (n - 1);
    warn(
      `${url} answered HTTP ${res.status}; retrying in ${delay}ms (attempt ${n + 1} of ${attempts})`,
    );
    await sleep(delay);
  }
}

async function main() {
  const key = process.argv[2];
  const pin = JSON.parse(readFileSync("pangloss.pin.json", "utf8"));
  const asset = pin.assets[key];
  if (!asset) {
    console.error(`no pinned asset for "${key}"; known: ${Object.keys(pin.assets).join(", ")}`);
    process.exit(1);
  }
  const url = `https://github.com/${pin.repo}/releases/download/${pin.tag}/${asset.name}`;
  const res = await fetchWithRetry(url);
  if (!res.ok) {
    console.error(`${url} answered HTTP ${res.status}`);
    process.exit(1);
  }
  const body = Buffer.from(await res.arrayBuffer());
  const actual = createHash("sha256").update(body).digest("hex");
  if (actual !== asset.sha256 || body.length !== asset.size) {
    console.error(
      `${asset.name}: sha256 ${actual} (${body.length} bytes), pin expects ${asset.sha256} (${asset.size})`,
    );
    process.exit(1);
  }
  const dir = join("packages", "vscode", "dist", "bin");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const out = join(dir, asset.name);
  writeFileSync(out, body);
  chmodSync(out, 0o755);
  console.log(`${asset.name} ${actual} -> ${out}`);

  // The licence and third-party notices of the redistributed binary, at the same tag, sha256-checked.
  const noticeDir = join("packages", "vscode", "dist", "pangloss-notices");
  rmSync(noticeDir, { recursive: true, force: true });
  mkdirSync(noticeDir, { recursive: true });
  for (const [file, want] of Object.entries(pin.notices ?? {})) {
    const noticeUrl = `https://raw.githubusercontent.com/${pin.repo}/${pin.tag}/${file}`;
    const r = await fetchWithRetry(noticeUrl);
    if (!r.ok) {
      console.error(`${noticeUrl} answered HTTP ${r.status}`);
      process.exit(1);
    }
    const text = Buffer.from(await r.arrayBuffer());
    const got = createHash("sha256").update(text).digest("hex");
    if (got !== want.sha256) {
      console.error(`${file}: sha256 ${got}, pin expects ${want.sha256}`);
      process.exit(1);
    }
    writeFileSync(join(noticeDir, file), text);
    console.log(`${file} ${got} -> ${join(noticeDir, file)}`);
  }
  if (Object.keys(pin.notices ?? {}).length === 0) {
    console.error(
      "pangloss.pin.json has no notices: the redistributed binary needs its licence files",
    );
    process.exit(1);
  }
}

function isMain() {
  if (!process.argv[1]) return false;
  const self = fileURLToPath(import.meta.url);
  try {
    return realpathSync(process.argv[1]) === realpathSync(self);
  } catch {
    return resolve(process.argv[1]) === resolve(self);
  }
}

if (isMain()) {
  await main();
}

// Downloads the pinned PanGloss binary for one platform key into packages/vscode/dist/bin and
// checks its sha256 against pangloss.pin.json. Used by the release workflow before `vsce package`.
// Usage: node scripts/fetch-pangloss.mjs <linux-x64|linux-arm64|darwin-x64|darwin-arm64|win32-x64>
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const key = process.argv[2];
const pin = JSON.parse(readFileSync("pangloss.pin.json", "utf8"));
const asset = pin.assets[key];
if (!asset) {
  console.error(`no pinned asset for "${key}"; known: ${Object.keys(pin.assets).join(", ")}`);
  process.exit(1);
}
const url = `https://github.com/${pin.repo}/releases/download/${pin.tag}/${asset.name}`;
const res = await fetch(url);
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

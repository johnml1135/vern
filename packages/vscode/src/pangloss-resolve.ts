import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { join } from "node:path";

// Stub. The real downloader (stream, verify, chmod, atomic rename, progress) is
// https://github.com/johnml1135/vern/issues/3. This file decides where the binary lives and
// whether a file on disk is the pinned one.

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

export function platformKey(platform: string, arch: string): string | undefined {
  if (arch !== "x64") return undefined;
  if (platform === "linux") return "linux-x64";
  if (platform === "win32") return "win32-x64";
  return undefined;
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
  | { kind: "override"; path: string }
  | { kind: "cached"; path: string }
  | { kind: "needs-download"; path: string; url: string; asset: PinAsset }
  | { kind: "unsupported"; platform: string; arch: string }
  | { kind: "corrupt"; path: string; expected: string; actual: string };

export interface ResolveInput {
  pin: Pin;
  platform: string;
  arch: string;
  storageDir: string;
  /** `vern.pangloss.path`; empty or undefined means none. */
  override?: string;
  exists: (path: string) => boolean;
  hash?: (path: string) => Promise<string>;
}

export async function resolvePangloss(input: ResolveInput): Promise<Resolution> {
  if (input.override) return { kind: "override", path: input.override };
  const key = platformKey(input.platform, input.arch);
  const asset = key ? input.pin.assets[key] : undefined;
  if (!asset) return { kind: "unsupported", platform: input.platform, arch: input.arch };
  const path = cachePath(input.storageDir, input.pin, asset);
  if (!input.exists(path)) {
    return { kind: "needs-download", path, url: downloadUrl(input.pin, asset), asset };
  }
  const actual = await (input.hash ?? sha256File)(path);
  if (actual !== asset.sha256) return { kind: "corrupt", path, expected: asset.sha256, actual };
  return { kind: "cached", path };
}

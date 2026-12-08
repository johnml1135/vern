import { realpathSync } from "node:fs";
import { resolve } from "node:path";

/** A path in the form two spellings of the same file agree on: absolute, symlinks resolved when the file exists, case-folded on Windows. */
export function normalizePath(p: string, platform: string = process.platform): string {
  let out = resolve(p);
  try {
    out = realpathSync(out);
  } catch {
    // Not on disk (a transcript stand-in, a path on another machine): the resolved path stands.
  }
  return platform === "win32" ? out.replaceAll("\\", "/").toLowerCase() : out;
}

export const samePath = (a: string, b: string, platform: string = process.platform): boolean =>
  normalizePath(a, platform) === normalizePath(b, platform);

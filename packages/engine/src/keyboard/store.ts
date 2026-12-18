import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, "_");

/** A Keyman keyboard the user imported: what `keyboardCostTable` needs, kept as the user's file (the `.kmx`). */
export interface ImportedKeyboard {
  /** The keyboard id; a `keyman:<id>` setting names it. */
  id: string;
  name: string;
  version: string;
  /** sha256 (hex) of the .kmp it came from: the cache key of its table. */
  sha256: string;
  /** The compiled `.kmx`, standard padded base64 (what `keyboardCostTable` takes). */
  kmx: string;
}

const isImported = (v: unknown): v is ImportedKeyboard => {
  const o = v as Record<string, unknown> | null;
  return (
    typeof o === "object" &&
    o !== null &&
    typeof o.id === "string" &&
    typeof o.name === "string" &&
    typeof o.version === "string" &&
    typeof o.sha256 === "string" &&
    typeof o.kmx === "string"
  );
};

/**
 * The imported Keyman keyboards on disk (`dir`): one JSON file each, with the raw `.kmx` as base64. A table is built
 * by PanGloss on demand, so none is stored. Without a `dir` it only memoises. A file written by an older Vern (it kept
 * the layers, not the `.kmx`) is not an imported keyboard: import the package again.
 */
export class KeyboardStore {
  readonly #dir: string | undefined;
  readonly #imported = new Map<string, ImportedKeyboard>();

  constructor(dir?: string) {
    this.#dir = dir;
  }

  saveImported(k: ImportedKeyboard): void {
    this.#imported.set(k.id, k);
    if (!this.#dir) return;
    mkdirSync(this.#dir, { recursive: true });
    writeFileSync(join(this.#dir, `keyman-${safe(k.id)}.json`), JSON.stringify(k));
  }

  imported(id: string): ImportedKeyboard | undefined {
    const memo = this.#imported.get(id);
    if (memo) return memo;
    if (!this.#dir) return undefined;
    try {
      const hit: unknown = JSON.parse(
        readFileSync(join(this.#dir, `keyman-${safe(id)}.json`), "utf8"),
      );
      if (!isImported(hit)) return undefined;
      this.#imported.set(id, hit);
      return hit;
    } catch {
      return undefined;
    }
  }
}

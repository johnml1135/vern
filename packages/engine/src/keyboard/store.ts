import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildCostTable } from "./cost-table.ts";
import { COST_MODEL_VERSION } from "./costs.ts";
import type { CostTable, KeyboardLayout } from "./types.ts";

const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, "_");

/**
 * One project's keyboards on disk (`dir`): imported Keyman layouts and built cost tables. A table is keyed by the
 * .kmp sha256 (Keyman) or by layout id + data version (CLDR), plus the cost-model version, so it rebuilds only when
 * its source or the priors change. Without a `dir` it only memoises.
 */
export class KeyboardStore {
  readonly #dir: string | undefined;
  readonly #tables = new Map<string, CostTable>();
  readonly #imported = new Map<string, KeyboardLayout>();

  constructor(dir?: string) {
    this.#dir = dir;
  }

  #read<T>(name: string): T | undefined {
    if (!this.#dir) return undefined;
    try {
      return JSON.parse(readFileSync(join(this.#dir, name), "utf8")) as T;
    } catch {
      return undefined;
    }
  }

  #write(name: string, v: unknown): void {
    if (!this.#dir) return;
    mkdirSync(this.#dir, { recursive: true });
    writeFileSync(join(this.#dir, name), JSON.stringify(v));
  }

  saveImported(layout: KeyboardLayout): void {
    const id = layout.id.replace(/^keyman:/, "");
    this.#imported.set(id, layout);
    this.#write(`keyman-${safe(id)}.json`, layout);
  }

  imported(id: string): KeyboardLayout | undefined {
    const hit = this.#imported.get(id) ?? this.#read<KeyboardLayout>(`keyman-${safe(id)}.json`);
    if (hit) this.#imported.set(id, hit);
    return hit;
  }

  /** The table of a layout, keyed by the source sha256 when it has one, else by layout id and version. */
  tableFor(layout: KeyboardLayout): CostTable {
    const key = `${layout.sha256 ? `sha256-${layout.sha256}` : `${layout.id}@${layout.version}`}.m${COST_MODEL_VERSION}`;
    const memo = this.#tables.get(key);
    if (memo) return memo;
    const name = `table-${safe(createHash("sha256").update(key).digest("hex").slice(0, 16))}-${safe(layout.id)}.json`;
    let t = this.#read<CostTable>(name);
    if (t?.schema !== "pangloss.costTable" || t.schemaVersion !== 1) {
      t = buildCostTable(layout);
      this.#write(name, t);
    }
    this.#tables.set(key, t);
    return t;
  }
}

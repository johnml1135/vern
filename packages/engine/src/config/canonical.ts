import type { ResolvedConfig } from "./types.ts";

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys); // array order is meaningful (O24)
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[k];
      if (v !== undefined) out[k] = sortKeys(v);
    }
    return out;
  }
  return value;
}

/** Same document, same bytes: keys sorted by code unit, no whitespace, arrays in order. */
export function canonicalize(config: ResolvedConfig): string {
  return JSON.stringify(sortKeys(config));
}

/**
 * The text sent to PanGloss as the resolved document (O14). The host does not hash it: PanGloss
 * hashes what it received and echoes `configHash`, which goes in the cache key.
 */
export function buildConfigPayload(config: ResolvedConfig): string {
  return canonicalize(config);
}

import type { ResolvedConfig } from "./types.ts";

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys); // array order is meaningful (O24)
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = Object.create(null);
    for (const k of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[k];
      if (v !== undefined) out[k] = sortKeys(v);
    }
    return out;
  }
  return value;
}

/**
 * The text sent to PanGloss as the resolved document (O14). The host does not hash it: PanGloss
 * hashes what it received and echoes `configHash` (cache key). `languageMap` is left out: the
 * host applies the folder map when it resolves a span's language, so PanGloss never sees it; `vernacular` (how the editor marks text) is left out for the same reason. Same document, same bytes: keys sorted by code unit, no whitespace, arrays in order. */
export function buildConfigPayload(config: ResolvedConfig): string {
  const { languageMap: _host, vernacular: _display, ...document } = config;
  return JSON.stringify(sortKeys(document));
}

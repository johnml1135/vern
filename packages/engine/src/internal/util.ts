import type { Result } from "../types.ts";

export const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A failed `Result` carrying an `EngineError`. */
export const fail = <T>(code: string, message: string): Result<T> => ({
  ok: false,
  error: { code, message },
});

/** First subtags that name no language: the private-use range, a wholly private tag, and `mis`, `mul`, `und`. */
const NO_LANGUAGE = /^(q[a-t][a-z]|x|mis|mul|und)$/;

/** Private-use subtags FieldWorks writes for a kind of writing system (libpalaso `CommonPrivateUseVariants`), not a language. */
const KINDS = new Set(["audio", "emic", "etic"]);

/**
 * For a tag whose first subtag names no language, that subtag and the name in the private part, which FieldWorks puts
 * first after `x` (`qaa-Latn-x-abc` -> `qaa-x-abc`; libpalaso `IetfLanguageTag`). Undefined for any other language.
 * libpalaso reads the name this way for `qaa` only; vern treats `qab` to `qtz` (and the rest) alike on purpose, as no
 * match is safer than the wrong grammar.
 */
export function privateLanguage(tag: string): string | undefined {
  const parts = tag.toLowerCase().split("-");
  const first = parts[0] as string;
  if (!NO_LANGUAGE.test(first)) return undefined;
  const x = parts.indexOf("x");
  const name = x < 0 ? undefined : parts[x + 1];
  return name && !KINDS.has(name) ? `${first}-x-${name}` : first;
}

/** What makes two tags the same language, script aside: the primary subtag, else `privateLanguage`. */
export const languageKey = (tag: string): string =>
  privateLanguage(tag) ?? (tag.toLowerCase().split("-")[0] as string);

/** Lets timers and I/O run; used between files so a large workspace cannot freeze the host. */
export const yieldToLoop = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** Optional string wire field: `undefined | null` -> `undefined`; non-string -> `null` (invalid). */
export function optString(v: unknown): string | undefined | null {
  if (v === undefined || v === null) return undefined;
  return typeof v === "string" ? v : null;
}

/** Optional string array wire field: `undefined | null` -> `undefined`; invalid -> `null`. */
export function optStringArray(v: unknown): string[] | undefined | null {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) return null;
  return v;
}

/**
 * A cell of an export a spreadsheet will open: one starting with `=`, `+`, `-`, `@` is read as a formula, so it gets a
 * leading apostrophe (the OWASP guard) and shows as text (#284).
 */
export const formulaSafe = (cell: string): string =>
  /^[=+\-@\t\r]/.test(cell) ? `'${cell}` : cell;

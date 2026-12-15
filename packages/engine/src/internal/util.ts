import type { Result } from "../types.ts";

export const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A failed `Result` carrying an `EngineError`. */
export const fail = <T>(code: string, message: string): Result<T> => ({
  ok: false,
  error: { code, message },
});

/** The primary language subtag of a BCP 47 tag, lowercased. */
export const primary = (tag: string): string => tag.toLowerCase().split("-")[0] as string;

/** Lets timers and I/O run; used between files so a large workspace cannot freeze the host. */
export const yieldToLoop = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/**
 * A cell of an export a spreadsheet will open: one starting with `=`, `+`, `-`, `@` is read as a formula, so it gets a
 * leading apostrophe (the OWASP guard) and shows as text (#284).
 */
export const formulaSafe = (cell: string): string =>
  /^[=+\-@\t\r]/.test(cell) ? `'${cell}` : cell;

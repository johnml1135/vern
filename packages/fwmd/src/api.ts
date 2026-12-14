// Whole-text entry points built on parse and serialize.
import type { Finding, ParseOptions, WriteOptions } from "./model.ts";
import { parse } from "./parse.ts";
import { serialize } from "./write.ts";

/** Reads `text` and returns its findings: the same `fwmd.*` ids as Motif's validator, with LSP-shaped ranges. */
export function validate(text: string, options: ParseOptions = {}): Finding[] {
  return parse(text, options).findings;
}

/** Reads `text` and writes it back in canonical form. */
export function canonicalize(text: string, options: ParseOptions & WriteOptions = {}): string {
  return serialize(parse(text, options), { ...options, canonical: true });
}

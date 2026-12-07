// The Guide's fenced blocks: motif-query, motif-claim and motif-show are key:value records.
import type { FenceBlock, FenceEntry, FenceKind } from "./model.ts";

export const FENCE_KINDS: readonly FenceKind[] = ["motif-query", "motif-claim", "motif-show"];

export function isFenceKind(lang: string | null | undefined): lang is FenceKind {
  return FENCE_KINDS.includes(lang as FenceKind);
}

/** Keys the Guide gives each block kind (ADR 0005 in Motif). Unknown keys are kept, not refused. */
export const FENCE_KEYS: Record<FenceKind, readonly string[]> = {
  "motif-query": ["id", "title", "run", "columns", "sort", "expect"],
  "motif-claim": ["id", "says", "words", "expect", "never", "support"],
  "motif-show": ["query", "show", "limit", "columns"],
};

/** Parses the body of a fence into ordered entries; continuation lines (indented) extend the last value. */
export function parseFenceBody(fence: FenceKind, body: string): FenceBlock {
  const entries: FenceEntry[] = [];
  for (const line of body === "" ? [] : body.split("\n")) {
    const m = /^([A-Za-z][\w-]*):(?: (.*)|)$/.exec(line);
    if (m) {
      entries.push({ key: m[1] ?? "", value: m[2] ?? "" });
    } else if (/^\s+\S/.test(line) && entries.length > 0 && entries.at(-1)?.key !== "") {
      const last = entries.at(-1) as FenceEntry;
      last.value += `\n${line}`;
    } else entries.push({ key: "", value: line });
  }
  return { kind: "fence", fence, entries };
}

/** A FenceBlock from the lines of a fence body (what a stored Guide keeps one paragraph each). */
export function fenceBlockFromLines(fence: FenceKind, lines: string[]): FenceBlock {
  return parseFenceBody(fence, lines.join("\n"));
}

export function writeFence(block: FenceBlock): string {
  const lines = block.entries.map((e) =>
    e.key === "" ? e.value : e.value === "" ? `${e.key}:` : `${e.key}: ${e.value}`,
  );
  return `\`\`\`${block.fence}\n${lines.join("\n")}${lines.length > 0 ? "\n" : ""}\`\`\``;
}

/** Entries of a key, in order (expect: is repeatable). */
export function fenceValues(block: FenceBlock, key: string): string[] {
  return block.entries.filter((e) => e.key === key).map((e) => e.value);
}

export interface Expectation {
  /** The raw text of one `expect:` line. */
  raw: string;
  predicate?: string;
}

/** Splits `expect: 100..150 where kind=alternate` into its count and optional predicate. */
export function parseExpect(raw: string): Expectation {
  const m = /^(.*?)\s+where\s+(.+)$/.exec(raw);
  return m ? { raw: (m[1] ?? "").trim(), predicate: m[2] ?? "" } : { raw: raw.trim() };
}

/**
 * Seeded random documents and the helpers the block-reading tests share. A failing test prints its seed, so the document
 * can be made again with `genDoc(mulberry32(seed), ...)`.
 */
import type { Extraction } from "../src/index.ts";
import {
  type BlockFormat,
  type BlockOutline,
  readBlocks,
  type ScanOptions,
  scanBlocks,
  stringSource,
  type TextSource,
} from "../src/index.ts";

/** Runs a generator that yields only to be stopped at, straight to its result. */
export function runSync<T>(steps: Generator<void, T>): T {
  let r = steps.next();
  while (!r.done) r = steps.next();
  return r.value;
}

export function scanString(
  text: string,
  format: BlockFormat,
  options?: ScanOptions,
): { source: TextSource; outline: BlockOutline } {
  const source = stringSource(text);
  const outline = runSync(scanBlocks(source, format, options));
  if (outline === undefined) throw new Error("scan aborted");
  return { source, outline };
}

/** The text read block by block and joined: what the whole file is defined to read as. */
export function readByBlocks(text: string, format: BlockFormat, options?: ScanOptions): Extraction {
  const { source, outline } = scanString(text, format, options);
  const r = runSync(readBlocks(source, outline));
  if (r === undefined) throw new Error("read aborted");
  return r;
}

/** Every span exactly: text, raw range, languages, role, and where each of its checkpoints points. */
export function exact(e: Extraction): string[] {
  const out: string[] = [];
  for (const s of e.spans)
    out.push(
      `S ${JSON.stringify([s.text, s.raw, s.languages ?? null, s.role ?? null, s.map.checkpoints])}`,
    );
  for (const d of e.diagnostics)
    out.push(`D ${JSON.stringify([d.severity, d.code, d.raw, d.message])}`);
  return out;
}

/** Each non-blank character with its raw offset and language, whatever way the spans are divided; plus the diagnostics. */
export function perChar(e: Extraction): string[] {
  const out: string[] = [];
  for (const sp of e.spans)
    for (let i = 0; i < sp.text.length; i++) {
      const c = sp.text[i] as string;
      if (/\s/.test(c)) continue;
      out.push(`${c}@${sp.map.toRaw(i)}:${(sp.languages ?? []).join(",")}`);
    }
  for (const d of e.diagnostics) out.push(`D ${d.code} ${JSON.stringify(d.raw)}`);
  return out;
}

export function firstDifference(a: string[], b: string[]): string {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++)
    if (a[i] !== b[i])
      return `#${i}\n  whole : ${(a[i] ?? "<none>").slice(0, 300)}\n  blocks: ${(b[i] ?? "<none>").slice(0, 300)}`;
  return "";
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rng = () => number;
const pick = <T>(r: Rng, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
const between = (r: Rng, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));

const WORDS = [
  "zorp",
  "blento",
  "quix",
  "glarn",
  "mivu",
  "tako",
  "sene",
  "lorem",
  "ipsum",
  "kal",
  "bwana",
  "ndege",
  "tuli",
  "roka",
  "minu",
  "afa",
  "pelu",
  "dosa",
  "weng",
  "yibo",
] as const;
const LABELS = ["ref", "foo", "Bar baz", "x1"] as const;

function words(r: Rng, n: number, fwmd: boolean): string {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    let w: string = pick(r, WORDS);
    const k = r();
    if (k < 0.05) w = `*${w}*`;
    else if (k < 0.08) w = `\`${w}\``;
    else if (k < 0.12) w = `[${w}](http://example.com/${w})`;
    else if (k < 0.16) w = `[${w}][${pick(r, LABELS)}]`;
    else if (k < 0.19) w = `[${pick(r, LABELS)}]`;
    else if (k < 0.21) w = "&amp;";
    else if (k < 0.23) w = `\\*${w}`;
    else if (fwmd && k < 0.27) w = `[${w}]{lang=${pick(r, ["abc", "xyz", "qq"])}}`;
    else if (fwmd && k < 0.29) w = `[${w}]{.v}`;
    else if (fwmd && k < 0.3) w = `[${w}]{.a}`;
    out.push(w);
  }
  return out.join(" ");
}

function lines(r: Rng, n: number, fwmd: boolean, wordsPer = [3, 10] as [number, number]): string[] {
  const out: string[] = [];
  // A line must not start with something that makes another block of it.
  for (let i = 0; i < n; i++)
    out.push(`${pick(r, WORDS)} ${words(r, between(r, wordsPer[0], wordsPer[1]), fwmd)}`);
  return out;
}

export interface GenOptions {
  fwmd: boolean;
  /** Stops adding blocks when the text is this long. */
  chars: number;
  /** Chance of a front matter, a BOM, CRLF line ends. */
  frontMatter?: number;
  bom?: number;
  crlf?: number;
}

/**
 * A random document from the constructs the block reader has to cut around. It leaves out the few constructs where
 * markdown-it, micromark and CommonMark disagree about a block (a bare `10.` list marker after a paragraph, a fence
 * inside a block quote's lazy continuation, a definition straight above html or an indented line): the
 * prototype found the whole reading wrong or the cut ambiguous there (prototype.md, 2.1).
 */
export function genDoc(r: Rng, o: GenOptions): string {
  const fw = o.fwmd;
  const parts: string[] = [];
  if (r() < (o.frontMatter ?? 0.3)) {
    const fm = ["---"];
    if (fw) {
      fm.push("fwmd: 1");
      if (r() < 0.8) fm.push("vernacular: tam");
      if (r() < 0.6) fm.push("analysis: en");
    } else fm.push("title: A test");
    fm.push("---");
    parts.push(fm.join("\n"));
  }
  let size = 0;
  let divDepth = 0;
  while (size < o.chars) {
    const k = r();
    let block: string;
    if (k < 0.32) block = lines(r, between(r, 1, 6), fw).join("\n");
    else if (k < 0.4) block = `${"#".repeat(between(r, 1, 3))} ${words(r, between(r, 1, 5), fw)}`;
    else if (k < 0.46) block = `${words(r, 3, fw)}\n${pick(r, ["===", "---"])}`;
    else if (k < 0.56) {
      const marker = pick(r, ["-", "*", "+", "1.", "2)"]);
      const items = between(r, 2, 8);
      const out: string[] = [];
      for (let i = 0; i < items; i++) {
        const m = marker.length > 1 ? `${i + 1}${marker.slice(1)}` : marker;
        out.push(`${m} ${words(r, between(r, 2, 8), fw)}`);
        if (r() < 0.2) out.push(`  ${pick(r, WORDS)} ${words(r, 3, fw)}`);
        if (r() < 0.15) out.push(`  - ${words(r, 3, fw)}`);
        if (r() < 0.1) out.push("");
      }
      block = out.join("\n");
    } else if (k < 0.62)
      block = lines(r, between(r, 1, 4), fw)
        .map((l) => `> ${l}`)
        .join("\n");
    else if (k < 0.7) {
      const ch = pick(r, ["`", "~"]).repeat(between(r, 3, 5));
      const info = r() < 0.4 ? pick(r, ["js", "text", ""]) : "";
      const body: string[] = [];
      for (let i = 0; i < between(r, 0, 6); i++) {
        body.push(
          r() < 0.2 ? "" : `${pick(r, WORDS)} ${pick(r, ["{", "}", "# x", "- y", "[z]", ":::"])}`,
        );
      }
      block = `${ch}${info}\n${body.join("\n")}\n${ch}`;
    } else if (k < 0.74) {
      block = pick(r, [
        `<div>\n${words(r, 4, false)}\n</div>`,
        `<!-- ${words(r, 3, false)}\n\n${words(r, 3, false)} -->`,
        `<p>${words(r, 3, false)}</p>`,
      ]);
    } else if (k < 0.78) {
      const rows = between(r, 1, 5);
      const out = [`| ${words(r, 2, false)} | ${words(r, 2, false)} |`, "| --- | --- |"];
      for (let i = 0; i < rows; i++) out.push(`| ${words(r, 2, false)} | ${words(r, 2, false)} |`);
      block = out.join("\n");
    } else if (k < 0.84)
      block = `[${pick(r, LABELS)}]: http://example.com/${pick(r, WORDS)}${r() < 0.3 ? ' "title"' : ""}`;
    else if (fw && k < 0.9) {
      if (divDepth > 0 && r() < 0.5) {
        block = ":::";
        divDepth--;
      } else {
        block = `::: {lang=${pick(r, ["abc", "xyz", ".v"])}}`;
        divDepth++;
      }
    } else if (fw && k < 0.94) {
      block = `\`\`\`{.gloss}\n\\tx${r() < 0.5 ? "-abc" : ""} ${words(r, 3, false)}\n\\gl ${words(r, 3, false)}\n\`\`\``;
    } else block = lines(r, between(r, 1, 3), fw).join("\n");
    parts.push(block);
    size += block.length + 2;
  }
  let text = parts.join(pick(r, ["\n\n", "\n\n", "\n\n\n", "\n \n"]));
  if (r() < 0.5) text += "\n";
  if (r() < (o.crlf ?? 0.25)) text = text.replace(/\n/g, "\r\n");
  if (r() < (o.bom ?? 0.15)) text = `\uFEFF${text}`;
  return text;
}

/** A text source that counts what is asked of it: the proof that nothing reads, or joins, more than a range at a time. */
export interface Spy {
  readonly source: TextSource;
  /** How many `text` calls so far. */
  calls: number;
  /** The characters the `text` calls returned since the counter was last reset. */
  chars: number;
  /** The length of the longest single `text` result. */
  longest: number;
  /** Every `text` result's length, in order. */
  readonly sizes: number[];
  /** Called after each `text` call with the number of calls made so far. */
  onCall?: ((calls: number) => void) | undefined;
}

export function spySource(text: string, onCall?: (calls: number) => void): Spy {
  const inner = stringSource(text);
  const spy: Spy = {
    calls: 0,
    chars: 0,
    longest: 0,
    sizes: [],
    onCall,
    source: {
      length: inner.length,
      lineCount: inner.lineCount,
      offsetAt: (l) => inner.offsetAt(l),
      lineAt: (o) => inner.lineAt(o),
      text(from, to) {
        const t = inner.text(from, to);
        spy.calls++;
        spy.chars += t.length;
        spy.longest = Math.max(spy.longest, t.length);
        spy.sizes.push(t.length);
        spy.onCall?.(spy.calls);
        return t;
      },
    },
  };
  return spy;
}

export interface StepStats {
  steps: number;
  /** The most text one step read from the source. */
  maxStepChars: number;
  /** The most CPU time one step took on this thread, in milliseconds (coarse: a few milliseconds at best). */
  maxStepMs: number;
  totalMs: number;
}

/** Runs `steps` one step at a time, noting what each step read from `spy` and how long it took. */
export function measure<T>(steps: Generator<void, T>, spy: Spy): { result: T; stats: StepStats } {
  const stats: StepStats = { steps: 0, maxStepChars: 0, maxStepMs: 0, totalMs: 0 };
  for (;;) {
    spy.chars = 0;
    // CPU time, not wall time: a busy machine cannot add to it.
    const t0 = process.threadCpuUsage();
    const r = steps.next();
    const used = process.threadCpuUsage(t0);
    const ms = (used.user + used.system) / 1000;
    stats.steps++;
    stats.totalMs += ms;
    stats.maxStepMs = Math.max(stats.maxStepMs, ms);
    stats.maxStepChars = Math.max(stats.maxStepChars, spy.chars);
    if (r.done) return { result: r.value, stats };
  }
}

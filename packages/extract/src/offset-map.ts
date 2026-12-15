import type { OffsetMap, Span } from "./types.ts";

/** One decoded unit group: a literal UTF-16 unit or an escape that decodes to 1-2 units. */
export interface Unit {
  /** Decoded text (1-2 UTF-16 units). */
  text: string;
  /** Raw offset of the first raw character. */
  raw: number;
  /** Raw length in UTF-16 units. */
  rawLength: number;
  /** Protected from edge trimming (e.g. whitespace inside an Android quoted string). */
  keep?: boolean;
}

/**
 * The segments of a map, flat: `[decoded, raw, length, rawLength]` for each. A 5 MB Guide holds 140,000 spans, each
 * with a map, so a map is two objects and not an object per segment and a tuple per checkpoint: what the host keeps
 * is what a major collection has to walk (#442).
 */
const SEG = 4;

class SegmentMap implements OffsetMap {
  /** The segments are `segs[from, to)`: a map's own array, or its stretch of a pool's chunk. */
  private readonly segs: ArrayLike<number>;
  private readonly from: number;
  private readonly to: number;
  private readonly length: number;
  private readonly endRaw: number;
  constructor(segs: ArrayLike<number>, from: number, to: number, length: number, endRaw: number) {
    this.segs = segs;
    this.from = from;
    this.to = to;
    this.length = length;
    this.endRaw = endRaw;
  }

  /** `[decodedIndex, rawOffset]` of each segment, made when asked: no reader of a span's text needs them. */
  get checkpoints(): readonly (readonly [number, number])[] {
    const out: (readonly [number, number])[] = [];
    for (let k = this.from; k < this.to; k += SEG)
      out.push([this.segs[k] as number, this.segs[k + 1] as number] as const);
    return out;
  }

  /** The index in `segs` of the segment holding decoded unit `i`, or -1. */
  private find(i: number): number {
    let lo = 0;
    let hi = (this.to - this.from) / SEG - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const at = this.from + mid * SEG;
      const decoded = this.segs[at] as number;
      if (i < decoded) hi = mid - 1;
      else if (i >= decoded + (this.segs[at + 2] as number)) lo = mid + 1;
      else return at;
    }
    return -1;
  }

  toRaw(i: number): number {
    if (i < 0 || i > this.length)
      throw new RangeError(`decoded index ${i} out of 0..${this.length}`);
    if (i === this.length) return this.endRaw;
    const at = this.find(i);
    const raw = this.segs[at + 1] as number;
    // Inside an escape every unit maps to the escape's start.
    return this.segs[at + 2] === this.segs[at + 3] ? raw + (i - (this.segs[at] as number)) : raw;
  }

  private rawEnd(i: number): number {
    const at = this.find(i);
    const raw = this.segs[at + 1] as number;
    return this.segs[at + 2] === this.segs[at + 3]
      ? raw + (i - (this.segs[at] as number)) + 1
      : raw + (this.segs[at + 3] as number);
  }

  rangeToRaw([start, end]: readonly [number, number]): [number, number] {
    if (start < 0 || end > this.length) {
      throw new RangeError(`range [${start}, ${end}] out of 0..${this.length}`);
    }
    if (end <= start) {
      const p = this.toRaw(start);
      return [p, p];
    }
    return [this.toRaw(start), this.rawEnd(end - 1)];
  }
}

/**
 * Room for the segments of many maps in a few typed arrays, so a map is one object and not an object and an array: a
 * 5 MB Guide holds 140,000 maps, and what the host keeps is what its major collections walk (#442).
 */
export class SegmentPool {
  private chunk = new Int32Array(0);
  private used = 0;

  /** `count` free slots: the chunk they are in, and where. */
  take(count: number): [Int32Array, number] {
    if (this.used + count > this.chunk.length) {
      this.chunk = new Int32Array(Math.max(count, 4096));
      this.used = 0;
    }
    const at = this.used;
    this.used += count;
    return [this.chunk, at];
  }
}

/** Builds a map from units in decoded order; contiguous literals merge into one checkpoint. */
export class OffsetMapBuilder {
  private readonly segs: number[] = [];
  private length = 0;
  private endRaw = 0;
  private readonly pool: SegmentPool | undefined;

  /** With a `pool` the built maps keep their segments in it, and the builder can be `reset` and used again. */
  constructor(pool?: SegmentPool) {
    this.pool = pool;
  }

  /** Empties the builder for the next map; the maps already built are not changed. */
  reset(): void {
    this.segs.length = 0;
    this.length = 0;
    this.endRaw = 0;
  }

  push(u: Unit): void {
    this.add(u.text.length, u.raw, u.rawLength);
  }

  /** `push` for a unit that is not an object (#253): `length` decoded units from `rawLength` raw ones at `raw`. */
  add(length: number, raw: number, rawLength: number): void {
    const n = this.segs.length;
    const literal = length === rawLength;
    if (
      literal &&
      n > 0 &&
      this.segs[n - 2] === this.segs[n - 1] &&
      (this.segs[n - 3] as number) + (this.segs[n - 1] as number) === raw
    ) {
      this.segs[n - 2] = (this.segs[n - 2] as number) + length;
      this.segs[n - 1] = (this.segs[n - 1] as number) + rawLength;
    } else {
      this.segs.push(this.length, raw, length, rawLength);
    }
    this.length += length;
    this.endRaw = raw + rawLength;
  }

  build(): OffsetMap {
    if (this.pool) {
      const [chunk, at] = this.pool.take(this.segs.length);
      for (let k = 0; k < this.segs.length; k++) chunk[at + k] = this.segs[k] as number;
      return new SegmentMap(chunk, at, at + this.segs.length, this.length, this.endRaw);
    }
    // A copy of exactly the size: a pushed-to array keeps room for 17 numbers, and the map is kept as long as the span.
    const own = this.segs.slice();
    return new SegmentMap(own, 0, own.length, this.length, this.endRaw);
  }
}

/** Identity map for text that starts at `rawStart` and is `length` units long. */
export function identityMap(rawStart: number, length: number): OffsetMap {
  return new SegmentMap(
    length === 0 ? [] : [0, rawStart, length, length],
    0,
    length === 0 ? 0 : SEG,
    length,
    rawStart + length,
  );
}

/** Builds a span's text and map from units. */
export function spanFromUnits(units: readonly Unit[]): {
  text: string;
  map: OffsetMap;
  raw: [number, number];
} {
  const b = new OffsetMapBuilder();
  let text = "";
  for (const u of units) {
    b.push(u);
    text += u.text;
  }
  const first = units[0];
  const last = units[units.length - 1];
  return {
    text,
    map: b.build(),
    raw: first && last ? [first.raw, last.raw + last.rawLength] : [0, 0],
  };
}

/**
 * LanguageTool `AnnotatedTextBuilder` shape over {@link OffsetMapBuilder}: `text` is checked prose that
 * maps one to one, `markup` is skipped raw syntax that still advances the raw offset, and `interpret`
 * is raw syntax read as other text (an escape). All positions are in original-file coordinates, as in
 * Harper's parsers; the checkpoint pairs follow cspell's `SourceMap` idea.
 */
export class AnnotatedTextBuilder {
  private readonly parts: Unit[] = [];
  private pos: number;
  constructor(rawStart = 0) {
    this.pos = rawStart;
  }

  /** Raw offset the next call starts at. */
  get position(): number {
    return this.pos;
  }

  text(s: string): this {
    for (const ch of s) this.interpret(ch, ch.length);
    return this;
  }

  markup(rawLength: number): this {
    this.pos += rawLength;
    return this;
  }

  interpret(decoded: string, rawLength: number, keep?: boolean): this {
    this.parts.push(
      keep
        ? { text: decoded, raw: this.pos, rawLength, keep }
        : { text: decoded, raw: this.pos, rawLength },
    );
    this.pos += rawLength;
    return this;
  }

  units(): Unit[] {
    return this.parts;
  }

  build(languages?: string[]): Span {
    const s = spanFromUnits(this.parts);
    return languages ? { ...s, languages } : s;
  }
}

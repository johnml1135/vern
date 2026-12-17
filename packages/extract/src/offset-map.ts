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

interface Segment {
  decoded: number;
  raw: number;
  length: number;
  rawLength: number;
}

class SegmentMap implements OffsetMap {
  readonly checkpoints: readonly (readonly [number, number])[];
  private readonly segs: readonly Segment[];
  private readonly length: number;
  private readonly endRaw: number;
  constructor(segs: readonly Segment[], length: number, endRaw: number) {
    this.segs = segs;
    this.length = length;
    this.endRaw = endRaw;
    this.checkpoints = segs.map((s) => [s.decoded, s.raw] as const);
  }

  private find(i: number): Segment | undefined {
    let lo = 0;
    let hi = this.segs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = this.segs[mid] as Segment;
      if (i < s.decoded) hi = mid - 1;
      else if (i >= s.decoded + s.length) lo = mid + 1;
      else return s;
    }
    return undefined;
  }

  toRaw(i: number): number {
    if (i < 0 || i > this.length)
      throw new RangeError(`decoded index ${i} out of 0..${this.length}`);
    if (i === this.length) return this.endRaw;
    const s = this.find(i) as Segment;
    // Inside an escape every unit maps to the escape's start.
    return s.length === s.rawLength ? s.raw + (i - s.decoded) : s.raw;
  }

  private rawEnd(i: number): number {
    const s = this.find(i) as Segment;
    return s.length === s.rawLength ? s.raw + (i - s.decoded) + 1 : s.raw + s.rawLength;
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

/** Builds a map from units in decoded order; contiguous literals merge into one checkpoint. */
export class OffsetMapBuilder {
  private readonly segs: Segment[] = [];
  private length = 0;
  private endRaw = 0;

  push(u: Unit): void {
    this.add(u.text.length, u.raw, u.rawLength);
  }

  /** `push` for a unit that is not an object (#253): `length` decoded units from `rawLength` raw ones at `raw`. */
  add(length: number, raw: number, rawLength: number): void {
    const last = this.segs[this.segs.length - 1];
    const literal = length === rawLength;
    if (literal && last && last.length === last.rawLength && last.raw + last.rawLength === raw) {
      last.length += length;
      last.rawLength += rawLength;
    } else {
      this.segs.push({ decoded: this.length, raw, length, rawLength });
    }
    this.length += length;
    this.endRaw = raw + rawLength;
  }

  build(): OffsetMap {
    return new SegmentMap(this.segs, this.length, this.endRaw);
  }
}

/** Identity map for text that starts at `rawStart` and is `length` units long. */
export function identityMap(rawStart: number, length: number): OffsetMap {
  return new SegmentMap(
    length === 0 ? [] : [{ decoded: 0, raw: rawStart, length, rawLength: length }],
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

/** Length of a leading byte order mark (0 or 1): it is no text, and readers start after it. */
export const bomLength = (raw: string): number => (raw.charCodeAt(0) === 0xfeff ? 1 : 0);

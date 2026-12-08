import type { OffsetMap } from "./types.ts";

/** One decoded unit group: a literal UTF-16 unit or an escape that decodes to 1-2 units. */
export interface Unit {
  /** Decoded text (1-2 UTF-16 units). */
  text: string;
  /** Raw offset of the first raw character. */
  raw: number;
  /** Raw length in UTF-16 units. */
  rawLength: number;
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
    const last = this.segs[this.segs.length - 1];
    const literal = u.text.length === u.rawLength;
    if (literal && last && last.length === last.rawLength && last.raw + last.rawLength === u.raw) {
      last.length += u.text.length;
      last.rawLength += u.rawLength;
    } else {
      this.segs.push({
        decoded: this.length,
        raw: u.raw,
        length: u.text.length,
        rawLength: u.rawLength,
      });
    }
    this.length += u.text.length;
    this.endRaw = u.raw + u.rawLength;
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

import type { MatchedSpan } from "./types.ts";

/** UTF-8 byte length of `text` (no Node Buffer dependency, safe in browser/webview bundles). */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i) ?? 0;
    bytes += cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    i += cp > 0xffff ? 2 : 1;
  }
  return bytes;
}

/**
 * Converts UTF-8 byte offsets `[start, end)` on NFC text into UTF-16 code-unit ranges for JS `string.slice()`.
 * Byte offsets landing mid-codepoint expand outward to whole code points so surrogate pairs are never split.
 */
export function utf8SpansToUtf16(text: string, spans: readonly MatchedSpan[]): MatchedSpan[] {
  if (spans.length === 0) return [];
  const nfc = text.normalize("NFC");
  // Build code-point boundary tables: byteStarts[k]..byteEnds[k] -> utf16Starts[k]..utf16Ends[k].
  const byteBounds: number[] = [0];
  const utf16Bounds: number[] = [0];
  let bytePos = 0;
  for (let i = 0; i < nfc.length; ) {
    const cp = nfc.codePointAt(i) ?? 0;
    const u16Len = cp > 0xffff ? 2 : 1;
    const u8Len = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    bytePos += u8Len;
    i += u16Len;
    byteBounds.push(bytePos);
    utf16Bounds.push(i);
  }
  const totalBytes = bytePos;

  const byteToUtf16Start = (b: number): number => {
    if (b <= 0) return 0;
    if (b >= totalBytes) return nfc.length;
    // Largest boundary <= b (floor to code-point start).
    let lo = 0;
    let hi = byteBounds.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((byteBounds[mid] as number) <= b) lo = mid;
      else hi = mid - 1;
    }
    return utf16Bounds[lo] as number;
  };

  const byteToUtf16End = (b: number): number => {
    if (b <= 0) return 0;
    if (b >= totalBytes) return nfc.length;
    // Smallest boundary >= b (ceil to code-point end).
    let lo = 0;
    let hi = byteBounds.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((byteBounds[mid] as number) >= b) hi = mid;
      else lo = mid + 1;
    }
    return utf16Bounds[lo] as number;
  };

  const out: MatchedSpan[] = [];
  for (const s of spans) {
    const startByte = Math.max(0, Math.min(s.start, totalBytes));
    const endByte = Math.max(0, Math.min(s.end, totalBytes));
    if (endByte <= startByte) continue;
    const start = byteToUtf16Start(startByte);
    const end = byteToUtf16End(endByte);
    if (end > start) out.push({ start, end });
  }
  return out;
}

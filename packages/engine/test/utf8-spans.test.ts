import { describe, expect, it } from "vitest";
import { utf8ByteLength, utf8SpansToUtf16 } from "../src/index.ts";

describe("utf8SpansToUtf16", () => {
  it("converts ASCII spans unchanged", () => {
    expect(utf8SpansToUtf16("prefix", [{ start: 1, end: 4 }])).toEqual([{ start: 1, end: 4 }]);
  });

  it("converts Tamil multi-byte characters and combining vowel signs", () => {
    // '-வில்லை': '-' (1 byte, 1 u16), 'வ' (3 bytes, 1 u16), 'ி' (3 bytes, 1 u16),
    // 'ல' (3 bytes, 1 u16), '்' (3 bytes, 1 u16), 'ல' (3 bytes, 1 u16), 'ை' (3 bytes, 1 u16)
    const text = "-வில்லை";
    expect(utf8ByteLength(text)).toBe(19);
    const spans = utf8SpansToUtf16(text, [{ start: 1, end: 19 }]);
    expect(spans).toEqual([{ start: 1, end: 7 }]);
    expect(text.slice(spans[0]!.start, spans[0]!.end)).toBe("வில்லை");
  });

  it("slices a mid-word Tamil syllable with pulli and vowel sign accurately", () => {
    // 'செல்கிறான்': செ (6 bytes, 2 u16) + ல் (6 bytes, 2 u16) + கி (6 bytes, 2 u16) + றா (6 bytes, 2 u16) + ன் (6 bytes, 2 u16)
    const text = "செல்கிறான்";
    // 'கிறா' starts at byte 12 and ends at byte 24
    const spans = utf8SpansToUtf16(text, [{ start: 12, end: 24 }]);
    expect(spans).toEqual([{ start: 4, end: 8 }]);
    expect(text.slice(spans[0]!.start, spans[0]!.end)).toBe("கிறா");
  });

  it("handles mixed ASCII, Tamil, and astral (4-byte UTF-8 / 2-unit UTF-16) characters", () => {
    // 'a' (1B, 1u16) + '😀' (4B, 2u16) + 'செல்' (12B, 4u16) + 'b' (1B, 1u16)
    const text = "a😀செல்b";
    expect(utf8ByteLength(text)).toBe(18);
    // 'செல்' is bytes 5..17 -> UTF-16 3..7
    const spans = utf8SpansToUtf16(text, [{ start: 5, end: 17 }]);
    expect(spans).toEqual([{ start: 3, end: 7 }]);
    expect(text.slice(spans[0]!.start, spans[0]!.end)).toBe("செல்");
    // '😀' is bytes 1..5 -> UTF-16 1..3
    const emoji = utf8SpansToUtf16(text, [{ start: 1, end: 5 }]);
    expect(emoji).toEqual([{ start: 1, end: 3 }]);
    expect(text.slice(emoji[0]!.start, emoji[0]!.end)).toBe("😀");
  });

  it("normalizes NFD input to NFC before mapping byte offsets", () => {
    // 'é' in NFD is 'e' + U+0301 (3 bytes total in NFD, 2 bytes in NFC)
    const nfd = "e\u0301x";
    const nfc = nfd.normalize("NFC");
    // In NFC, 'é' is 2 bytes, 'x' is bytes 2..3 -> UTF-16 1..2
    const spans = utf8SpansToUtf16(nfd, [{ start: 2, end: 3 }]);
    expect(spans).toEqual([{ start: 1, end: 2 }]);
    expect(nfc.slice(spans[0]!.start, spans[0]!.end)).toBe("x");
  });

  it("clamps out-of-range and mid-codepoint offsets safely and drops empty spans", () => {
    const text = "😀a";
    expect(utf8SpansToUtf16(text, [])).toEqual([]);
    // Mid-codepoint inside 4-byte emoji expands outward to the whole surrogate pair
    expect(utf8SpansToUtf16(text, [{ start: 1, end: 3 }])).toEqual([{ start: 0, end: 2 }]);
    // Out-of-bounds end clamps to total length, empty/reversed spans are skipped
    expect(
      utf8SpansToUtf16(text, [
        { start: -5, end: 99 },
        { start: 4, end: 4 },
        { start: 5, end: 2 },
      ]),
    ).toEqual([{ start: 0, end: 3 }]);
  });
});

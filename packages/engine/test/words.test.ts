import { describe, expect, it } from "vitest";
import { vernacularFilter, wordAtOffset, wordsOfText } from "../src/index.ts";
import { segmenter } from "./segmenter.ts";

const file = (text: string, path = "a.txt") => ({ path, text });

describe("the words of a text, for the panel, hover and selection", () => {
  it("gives the whole word under the cursor for an apostrophe and a single hyphen", async () => {
    const text = "the ng'ombe and rata-rata ran";
    for (const [word, inside] of [
      ["ng'ombe", text.indexOf("'")],
      ["rata-rata", text.indexOf("-")],
      ["rata-rata", text.indexOf("rata-rata") + 1],
    ] as const) {
      const r = await wordAtOffset(file(text), inside, { segmenter });
      expect(r).toEqual({
        ok: true,
        value: { text: word, start: text.indexOf(word), end: text.indexOf(word) + word.length },
      });
    }
  });

  it("joins a word across U+2010 and U+2011 as it does across a hyphen-minus, offsets included", async () => {
    const text = "ab\u2010cd ef\u2011gh ij-kl mn\u2013op";
    const r = await wordsOfText(file(text), { segmenter });
    expect(r.ok && r.value.map((w) => [w.text, w.start, w.end])).toEqual([
      ["ab\u2010cd", 0, 5],
      ["ef\u2011gh", 6, 11],
      ["ij-kl", 12, 17],
      ["mn", 18, 20],
      ["op", 21, 23],
    ]);
    const at = await wordAtOffset(file(text), 2, { segmenter });
    expect(at).toEqual({ ok: true, value: { text: "ab\u2010cd", start: 0, end: 5 } });
  });

  it("asks PanGloss to join hyphens, and takes its answer as it comes", async () => {
    const sent: unknown[] = [];
    const spy = {
      segment: async (req: unknown) => {
        sent.push(req);
        return { ok: true as const, value: { words: [{ start: 0, end: 3, text: "a-b" }] } };
      },
    };
    const r = await wordsOfText(file("a-b"), { segmenter: spy as never });
    expect(sent).toEqual([{ mode: "words", text: "a-b\n", hyphens: "join" }]);
    expect(r.ok && r.value.map((w) => w.text)).toEqual(["a-b"]);
    // PanGloss said "a" and "b" apart: Vern no longer joins them itself.
    const apart = {
      segment: async () => ({
        ok: true as const,
        value: {
          words: [
            { start: 0, end: 1, text: "a" },
            { start: 2, end: 3, text: "b" },
          ],
        },
      }),
    };
    const r2 = await wordsOfText(file("a-b"), { segmenter: apart as never });
    expect(r2.ok && r2.value.map((w) => w.text)).toEqual(["a", "b"]);
  });

  it("finds a word at either edge but nothing in the gap between words", async () => {
    const text = "aa bb";
    const at = async (n: number) => {
      const r = await wordAtOffset(file(text), n, { segmenter });
      return r.ok ? r.value?.text : "error";
    };
    expect(await at(0)).toBe("aa");
    expect(await at(2)).toBe("aa");
    expect(await at(3)).toBe("bb");
    expect(await at(5)).toBe("bb");
  });

  it("selection words are those wholly inside the range, joined as search joins them", async () => {
    const text = "aa ng'ombe rata-rata cc";
    const r = await wordsOfText(file(text), {
      segmenter,
      range: [text.indexOf("ng"), text.indexOf(" cc")],
    });
    expect(r.ok && r.value.map((w) => w.text)).toEqual(["ng'ombe", "rata-rata"]);
  });

  it("segments only a window around the cursor, not the whole paragraph", async () => {
    const sent: number[] = [];
    const spy = {
      segment: (req: { text: string }, o: never) => {
        sent.push(req.text.length);
        return segmenter.segment(req as never, o);
      },
    } as unknown as typeof segmenter;
    const text = `${"word ".repeat(20_000)}target ${"word ".repeat(20_000)}`;
    const r = await wordAtOffset(file(text), text.indexOf("target") + 2, { segmenter: spy });
    expect(r.ok && r.value?.text).toBe("target");
    expect(Math.max(...sent)).toBeLessThan(1000);
  });

  it("decides the language only of the spans in the window, not of every span of a big file (#402)", async () => {
    // 5,000 paragraphs; a window on one of them. Resolving each span's languages is host time on a 5 MB Guide.
    const text = Array.from({ length: 5_000 }, (_, i) => `<p>word${i}</p>`).join("");
    const asked: string[][] = [];
    const real = vernacularFilter(["sw"], () => ({ default: "sw" }));
    const vernacular = {
      ...real,
      accepts: (languages: readonly string[]) => {
        asked.push([...languages]);
        return real.accepts(languages);
      },
    };
    const at = text.indexOf("word2500") + 2;
    const r = await wordAtOffset(file(`<r>${text}</r>`, "a.xml"), at + 3, {
      segmenter,
      vernacular,
    });
    expect(r.ok && r.value?.text).toBe("word2500");
    expect(asked.length).toBeLessThan(5);
  });

  it("skips text of another language, as search does", async () => {
    const text = '<r><p xml:lang="ar">kitabu</p></r>';
    const vernacular = vernacularFilter(["sw"], () => ({ default: "sw" }));
    const r = await wordAtOffset(file(text, "a.xml"), text.indexOf("kitabu") + 1, {
      segmenter,
      vernacular,
    });
    expect(r).toEqual({ ok: true, value: undefined });
  });

  it("maps a word inside an escape back to the raw file", async () => {
    const text = "<r><p>a&#98;c dd</p></r>";
    const r = await wordsOfText(file(text, "a.xml"), { segmenter });
    expect(r.ok && r.value.map((w) => text.slice(w.start, w.end))).toEqual(["a&#98;c", "dd"]);
  });

  describe("a word at the window's edge", () => {
    const hit = async (text: string, offset: number) => {
      const r = await wordAtOffset(file(text), offset, { segmenter });
      return r.ok ? r.value : "error";
    };

    it("comes back whole when it is far longer than the window", async () => {
      const text = `aa ${"x".repeat(600)} bb`;
      for (const at of [3, 303, 603]) {
        expect(await hit(text, at)).toEqual({ text: "x".repeat(600), start: 3, end: 603 });
      }
    });

    it("comes back whole at 300 units, and a word crossing the edge is read from both sides", async () => {
      const long = "y".repeat(300);
      const text = `${"word ".repeat(100)}${long} ${"word ".repeat(100)}`;
      const start = 500;
      for (const at of [start, start + 150, start + 300]) {
        expect(await hit(text, at)).toEqual({ text: long, start, end: start + 300 });
      }
    });

    it("keeps an astral letter whole when the window edge falls inside it", async () => {
      const long = "\u{1d431}".repeat(300); // 600 units
      const text = `aa ${long} bb`;
      // Cursors near each end, so only one edge of the window cuts the word. PanGloss does not take U+FFFD (what a cut pair becomes on the wire) for a letter.
      const strict = {
        segment: async (req: { text: string }) => ({
          ok: true,
          value: {
            words: [...req.text.matchAll(/[^\s\uFFFD]+/gu)].map((m) => ({
              start: m.index,
              end: m.index + m[0].length,
              text: m[0],
            })),
          },
        }),
      } as unknown as typeof segmenter;
      for (const at of [5, 6, 7, 8, 598, 599, 600, 601]) {
        const r = await wordAtOffset(file(text), at, { segmenter: strict });
        expect(r).toEqual({ ok: true, value: { text: long, start: 3, end: 603 } });
      }
    });

    it("gives the later word when two words touch at the cursor", async () => {
      const touching = {
        segment: async (req: { text: string }) => ({
          ok: true,
          value: {
            words: [
              { start: 0, end: 2, text: req.text.slice(0, 2) },
              { start: 2, end: 4, text: req.text.slice(2, 4) },
            ],
          },
        }),
      } as unknown as typeof segmenter;
      const r = await wordAtOffset(file("abcd"), 2, { segmenter: touching });
      expect(r).toEqual({ ok: true, value: { text: "cd", start: 2, end: 4 } });
      const end = await wordAtOffset(file("abcd"), 4, { segmenter: touching });
      expect(end).toEqual({ ok: true, value: { text: "cd", start: 2, end: 4 } });
    });
  });
});

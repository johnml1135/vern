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
});

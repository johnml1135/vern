import { describe, expect, it } from "vitest";
import { findWordforms, vernacularFilter } from "../src/index.ts";
import { segmenter } from "./segmenter.ts";

describe("the vernacular filter never matches across scripts", () => {
  const find = (lang: string, vernacular: string) =>
    findWordforms([{ path: "a.xml", text: `<r><p xml:lang="${lang}">kitabu</p></r>` }], {
      segmenter,
      vernacular: vernacularFilter([vernacular], () => ({ default: vernacular })),
    }).then((r) => [...r.wordforms.keys()]);

  it("skips sr-Latn text for an sr-Cyrl project, as chooseGrammar does", async () => {
    expect(await find("sr-Latn", "sr-Cyrl")).toEqual([]);
  });
  it("still takes the same script, and a tag with no script", async () => {
    expect(await find("sr-Cyrl", "sr-Cyrl")).toEqual(["kitabu"]);
    expect(await find("sr", "sr-Cyrl")).toEqual(["kitabu"]);
    expect(await find("id-ID", "id")).toEqual(["kitabu"]);
  });
});

import { describe, expect, it } from "vitest";
import { FakeEngine } from "../src/fake-engine.ts";
import { posSignature } from "../src/roots/document.ts";
import type { ServeResult } from "../src/serve-client.ts";
import {
  displayMorpheme,
  formatStemParse,
  mapMorphemeInfo,
  mapStemPreview,
  mapStems,
} from "../src/stems.ts";

const NOUN = posSignature({ id: "n", label: "noun" }, 3);
const wire = (classInfo: unknown): ServeResult =>
  ({
    id: "1",
    type: "result",
    complete: true,
    classInfo,
    results: [
      {
        word: "kitabu",
        status: "choices",
        complete: true,
        choices: [
          { stem: "kitab", classes: [NOUN], parse: { morphemes: ["kitab", "u"], rootIndex: 0 } },
        ],
      },
    ],
  }) as unknown as ServeResult;
const INFO = {
  name: "class 7/8",
  parts: [{ kind: "pos", id: "n", name: "noun" }],
  sampleRoots: ["kiti", "kisu", "kitu"],
};

describe("mapStems classInfo (PanGloss v0.41.0, #1262)", () => {
  it("hands each choice the info of its classes, by the id the choice carries", () => {
    const r = mapStems(wire({ [NOUN.id]: INFO }), ["kitabu"]);
    expect(r.ok && r.value.results[0]?.choices[0]?.info).toEqual({ [NOUN.id]: INFO });
  });

  it("accepts the empty map a reply with no choices carries", () => {
    const r = mapStems(
      {
        id: "1",
        type: "result",
        complete: true,
        classInfo: {},
        results: [{ word: "x", status: "none", choices: [], complete: true }],
      } as unknown as ServeResult,
      ["x"],
    );
    expect(r.ok).toBe(true);
  });

  it.each([
    ["absent", undefined],
    ["not an object", []],
    ["a class missing", {}],
    ["more than three roots", { [NOUN.id]: { ...INFO, sampleRoots: ["a", "b", "c", "d"] } }],
    [
      "an unknown part kind",
      { [NOUN.id]: { ...INFO, parts: [{ kind: "x", id: "n", name: "n" }] } },
    ],
  ])("refuses a reply whose classInfo is %s", (_n, classInfo) => {
    const r = mapStems(wire(classInfo), ["kitabu"]);
    expect(!r.ok && r.error.code).toBe("bad_reply");
  });
});

describe("mapStems / mapStemPreview morphemeInfo (PanGloss v0.45.0, #1432)", () => {
  const GUID = "e923d8f9-4236-40fd-8332-a5876aa9510c";
  const batchReply = (
    morphemeInfo: unknown,
    morphemes: string[] = [GUID, "dada"],
    rootIndex = 1,
  ): ServeResult =>
    ({
      id: "1",
      type: "result",
      complete: true,
      classInfo: { [NOUN.id]: INFO },
      morphemeInfo,
      results: [
        {
          word: "tada",
          status: "choices",
          complete: true,
          choices: [{ stem: "dada", classes: [NOUN], parse: { morphemes, rootIndex } }],
        },
      ],
    }) as unknown as ServeResult;

  const previewReply = (
    morphemeInfo: unknown,
    morphemes: string[] = [GUID, "dada"],
    rootIndex = 1,
  ): ServeResult =>
    ({
      id: "1",
      type: "result",
      op: "stems",
      word: "tada",
      status: "choices",
      complete: true,
      classInfo: { [NOUN.id]: INFO },
      morphemeInfo,
      choices: [{ stem: "dada", classes: [NOUN], parse: { morphemes, rootIndex } }],
    }) as unknown as ServeResult;

  it("mapMorphemeInfo parses form, optional gloss/kind, and ignores null or absent optionals", () => {
    expect(mapMorphemeInfo({ form: "ta-", gloss: "2SG", kind: "prefix" })).toEqual({
      form: "ta-",
      gloss: "2SG",
      kind: "prefix",
    });
    expect(mapMorphemeInfo({ form: "-d", gloss: null, kind: null })).toEqual({ form: "-d" });
    expect(mapMorphemeInfo({ form: "-d" })).toEqual({ form: "-d" });
    expect(mapMorphemeInfo({ form: "" })).toBeUndefined();
    expect(mapMorphemeInfo({})).toBeUndefined();
    expect(mapMorphemeInfo({ form: "-d", gloss: 42 })).toBeUndefined();
    expect(mapMorphemeInfo({ form: "-d", kind: false })).toBeUndefined();
    expect(mapMorphemeInfo(null)).toBeUndefined();
  });

  it("attaches per-choice morphemeInfo and keeps parse.morphemes unchanged as authored keys", () => {
    const r = mapStems(
      batchReply({
        [GUID]: { form: "ta-", gloss: "2SG", kind: "prefix" },
        unused: { form: "-x", gloss: null },
      }),
      ["tada"],
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const c = r.value.results[0]?.choices[0];
    expect(c?.parse).toEqual({ morphemes: [GUID, "dada"], rootIndex: 1 });
    expect(c?.morphemeInfo).toEqual({ [GUID]: { form: "ta-", gloss: "2SG", kind: "prefix" } });
  });

  it("accepts empty morphemeInfo for root-only parses and empty choices", () => {
    const rootOnly = mapStems(batchReply({}, ["dada"], 0), ["tada"]);
    expect(rootOnly.ok && rootOnly.value.results[0]?.choices[0]?.morphemeInfo).toEqual({});

    const none = mapStems(
      {
        id: "1",
        type: "result",
        complete: true,
        classInfo: {},
        morphemeInfo: {},
        results: [{ word: "zzz", status: "none", choices: [], complete: true }],
      } as unknown as ServeResult,
      ["zzz"],
    );
    expect(none.ok).toBe(true);
  });

  it.each([
    ["null", null],
    ["not an object", []],
    ["an entry with empty form", { [GUID]: { form: "" } }],
    ["an entry missing form", { [GUID]: { gloss: "2SG" } }],
    ["an entry with non-string gloss", { [GUID]: { form: "ta-", gloss: 1 } }],
    ["a non-root key missing", {}],
  ])("refuses a batch reply whose morphemeInfo is %s", (_n, morphemeInfo) => {
    const r = mapStems(batchReply(morphemeInfo), ["tada"]);
    expect(!r.ok && r.error.code).toBe("bad_reply");
  });

  it("maps morphemeInfo on StemPreview and refuses malformed preview morphemeInfo", () => {
    const ok = mapStemPreview(
      previewReply({ [GUID]: { form: "ta-", gloss: null, kind: "prefix" } }),
    );
    expect(ok).toEqual({
      ok: true,
      value: {
        parses: true,
        parse: { morphemes: [GUID, "dada"], rootIndex: 1 },
        morphemeInfo: { [GUID]: { form: "ta-", kind: "prefix" } },
      },
    });
    const bad = mapStemPreview(previewReply({ [GUID]: { form: "" } }));
    expect(!bad.ok && bad.error.code).toBe("bad_reply");
    const missing = mapStemPreview(previewReply({}));
    expect(!missing.ok && missing.error.code).toBe("bad_reply");
  });

  it("displayMorpheme and formatStemParse resolve non-root keys, leave rootIndex untouched, and avoid +- with hyphenated affixes", () => {
    const info = {
      [GUID]: { form: "ta-" },
      sfx: { form: "-d" },
      bare: { form: "ta" },
      dada: { form: "WRONG" },
    };
    expect(displayMorpheme(GUID, info)).toBe("ta-");
    expect(displayMorpheme("unknown", info)).toBe("unknown");
    expect(displayMorpheme(GUID, undefined)).toBe(GUID);
    expect(formatStemParse({ morphemes: [GUID, "dada"], rootIndex: 1 }, info)).toBe("ta-dada");
    expect(formatStemParse({ morphemes: ["da", "sfx"], rootIndex: 0 }, info)).toBe("da-d");
    expect(formatStemParse({ morphemes: [GUID, "da", "sfx"], rootIndex: 1 }, info)).toBe("ta-da-d");
    expect(formatStemParse({ morphemes: ["bare", "dada"], rootIndex: 1 }, info)).toBe("ta+dada");
    expect(formatStemParse({ morphemes: [GUID, "dada"], rootIndex: 1 })).toBe(`${GUID}+dada`);
    expect(formatStemParse({ morphemes: ["dada"], rootIndex: 0 }, info)).toBe("dada");
  });

  it("handles prototype-property keys like constructor, __proto__ and missing toString safely", () => {
    const wireJson = JSON.parse(
      `{"id":"1","type":"result","complete":true,"classInfo":${JSON.stringify({ [NOUN.id]: INFO })},"morphemeInfo":{"constructor":{"form":"ta-","gloss":"2SG","kind":"prefix"},"__proto__":{"form":"-d","kind":"suffix"}},"results":[{"word":"tad","status":"choices","complete":true,"choices":[{"stem":"da","classes":[${JSON.stringify(NOUN)}],"parse":{"morphemes":["constructor","da","__proto__"],"rootIndex":1}}]}]}`,
    ) as ServeResult;
    const r = mapStems(wireJson, ["tad"]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const mInfo = r.value.results[0]?.choices[0]?.morphemeInfo;
    expect(mInfo).toBeDefined();
    expect(Object.getPrototypeOf(mInfo)).toBe(Object.prototype);
    expect(Object.hasOwn(mInfo as object, "constructor")).toBe(true);
    expect(Object.hasOwn(mInfo as object, "__proto__")).toBe(true);
    expect(displayMorpheme("toString", mInfo)).toBe("toString");
    expect(
      formatStemParse({ morphemes: ["constructor", "da", "__proto__"], rootIndex: 1 }, mInfo),
    ).toBe("ta-da-d");

    // Inherited Object.prototype property must not satisfy a missing non-root key.
    const missingProto = mapStems(batchReply({}, ["toString", "dada"], 1), ["tada"]);
    expect(!missingProto.ok && missingProto.error.code).toBe("bad_reply");
  });

  it("preserves morphemeInfo through stems({ groupByStem: true, wordCounts }) and FakeEngine", async () => {
    const info = { [GUID]: { form: "ta-", gloss: "2SG", kind: "prefix" } };
    const e = new FakeEngine({
      analyses: {},
      known: [],
      stems: {
        tada: [
          {
            stem: "dada",
            classes: [NOUN],
            parse: { morphemes: [GUID, "dada"], rootIndex: 1 },
            morphemeInfo: info,
          },
        ],
      },
    });
    await e.loadProject("/p");
    const stems = await e.stems(["tada"], { groupByStem: true, wordCounts: { tada: 3 } });
    expect(stems.ok && stems.value.results[0]?.choices[0]?.morphemeInfo).toEqual(info);
    expect(stems.ok && stems.value.candidates?.[0]?.words[0]).toMatchObject({
      word: "tada",
      count: 3,
      morphemeInfo: info,
    });
    const preview = await e.stemPreview("tada", "dada", NOUN);
    expect(preview).toEqual({
      ok: true,
      value: {
        parses: true,
        parse: { morphemes: [GUID, "dada"], rootIndex: 1 },
        morphemeInfo: info,
      },
    });
  });

  it("accepts NFC-normalized echoed word when asked word is NFD", () => {
    const nfd = "a\u0301d";
    const nfc = "\u00e1d";
    const reply: ServeResult = {
      id: "1",
      type: "result",
      complete: true,
      classInfo: { [NOUN.id]: INFO },
      results: [
        {
          word: nfc,
          status: "choices",
          complete: true,
          choices: [{ stem: nfc, classes: [NOUN], parse: { morphemes: [nfc], rootIndex: 0 } }],
        },
      ],
    };
    const r = mapStems(reply, [nfd]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.results[0]?.word).toBe(nfc);
  });
});

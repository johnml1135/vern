import { describe, expect, it } from "vitest";
import { posSignature } from "../src/roots/document.ts";
import type { ServeResult } from "../src/serve-client.ts";
import { mapStems } from "../src/stems.ts";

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

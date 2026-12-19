import { describe, expect, it } from "vitest";
import { describeHasStemClasses, mapInventory as map } from "../src/inventory.ts";
import type { ServeResult } from "../src/serve-client.ts";

const mapInventory = (reply: Record<string, unknown>) =>
  map({ id: "1", type: "result", ...reply } as ServeResult);

const sig = (c: string) => `sig_${c.repeat(64)}`;
const cls = (over: Record<string, unknown> = {}) => ({
  id: sig("a"),
  pos: { id: "n", label: "noun" },
  features: [
    { feature: { id: "f", label: "Number" }, value: { symbolic: [{ id: "s", label: "sg" }] } },
  ],
  mpr: [{ id: "m", label: "irreg" }],
  canonicalEncoding: "enc",
  entryCount: 4,
  info: { name: "noun", parts: [], sampleRoots: ["a", "b"] },
  ...over,
});

describe("mapInventory", () => {
  it("reads present stemClasses, with the fields of PanGloss #1111", () => {
    const r = mapInventory({ complete: true, stemClasses: [cls()] });
    expect(r).toEqual({
      ok: true,
      value: {
        complete: true,
        stemClasses: [
          {
            id: sig("a"),
            pos: { id: "n", label: "noun" },
            features: cls().features,
            mpr: cls().mpr,
            canonicalEncoding: "enc",
            entryCount: 4,
            info: { name: "noun", parts: [], sampleRoots: ["a", "b"] },
          },
        ],
      },
    });
  });

  it("keeps present and empty apart from absent", () => {
    const empty = mapInventory({ complete: true, stemClasses: [] });
    expect(empty.ok && empty.value.stemClasses).toEqual([]);
    for (const reply of [{ complete: true }, { complete: true, stemClasses: null }]) {
      const absent = mapInventory(reply);
      expect(absent.ok && "stemClasses" in absent.value).toBe(false);
    }
  });

  it("lifts properNoun only when it is true", () => {
    const r = mapInventory({
      complete: true,
      stemClasses: [
        cls({ id: sig("a"), properNoun: true }),
        cls({ id: sig("b"), properNoun: false }),
        cls({ id: sig("c"), properNoun: null }),
        cls({ id: sig("d") }),
      ],
    });
    const flags = r.ok ? (r.value.stemClasses ?? []).map((c) => c.properNoun) : [];
    expect(flags).toEqual([true, undefined, undefined, undefined]);
  });

  it("accepts a class with no part of speech", () => {
    const r = mapInventory({ complete: true, stemClasses: [cls({ pos: null })] });
    expect(r.ok && r.value.stemClasses?.[0]?.pos).toBeNull();
  });

  it("keeps the stop of an incomplete answer", () => {
    const r = mapInventory({ complete: false, stopReason: "work_limit", stemClasses: [] });
    expect(r).toEqual({
      ok: true,
      value: { complete: false, stopReason: "work_limit", stemClasses: [] },
    });
  });

  it("maps featureAbbreviations alongside or without stemClasses", () => {
    const r = mapInventory({
      complete: true,
      featureAbbreviations: {
        standard: [{ abbreviation: "PST", fullForm: "past" }],
        grammar: [
          { abbreviation: "pst", fullForm: "past", standard: true },
          { abbreviation: "v-ut", fullForm: null, standard: false },
        ],
        undefined: ["v-ut"],
      },
    });
    expect(r).toEqual({
      ok: true,
      value: {
        complete: true,
        featureAbbreviations: {
          standard: [{ abbreviation: "PST", fullForm: "past" }],
          grammar: [
            { abbreviation: "pst", fullForm: "past", standard: true },
            { abbreviation: "v-ut", standard: false },
          ],
          undefined: ["v-ut"],
        },
      },
    });
  });

  it("fails when featureAbbreviations is malformed", () => {
    const r = mapInventory({ complete: true, featureAbbreviations: { standard: "bad" } });
    expect(!r.ok && r.error.code).toBe("bad_reply");
  });

  it.each([
    ["a non-list", { complete: true, stemClasses: {} }],
    ["a bad id", { complete: true, stemClasses: [cls({ id: "nope" })] }],
    ["no entryCount", { complete: true, stemClasses: [cls({ entryCount: undefined })] }],
    [
      "snake_case keys",
      {
        complete: true,
        stemClasses: [{ ...cls(), canonicalEncoding: undefined, canonical_encoding: "x" }],
      },
    ],
    ["no complete", { stemClasses: [] }],
  ])("fails the reply for %s", (_n, reply) => {
    const r = mapInventory(reply);
    expect(!r.ok && r.error.code).toBe("bad_reply");
  });
});

describe("describeHasStemClasses", () => {
  const described = (inventory: unknown) => ({ interfaces: { serveOps: { inventory } } });
  it("is true when answer lists stemClasses and stemClassFields is named", () => {
    expect(
      describeHasStemClasses(
        described({ answer: ["complete", "classes", "stemClasses"], stemClassFields: ["id"] }),
      ),
    ).toBe(true);
  });
  it("is false for a PanGloss that predates it, whatever else is in the answer", () => {
    expect(describeHasStemClasses(described({ answer: ["complete", "classes"] }))).toBe(false);
    expect(describeHasStemClasses(described({ classFields: ["token"] }))).toBe(false);
    expect(describeHasStemClasses(described({ answer: ["stemClasses"] }))).toBe(false);
    expect(describeHasStemClasses({})).toBe(false);
    expect(describeHasStemClasses(undefined)).toBe(false);
  });
});

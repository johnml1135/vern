import { describe, expect, it } from "vitest";
import { toldApart } from "./project-names.ts";

describe("toldApart (#606)", () => {
  it("adds the folder only to names that are equal", () => {
    expect(
      toldApart([
        { name: "tam", source: "/a/one/tam.fwdata" },
        { name: "tam", source: "/a/two/tam.fwdata" },
        { name: "swh", source: "/a/one/swh.fwdata" },
      ]),
    ).toEqual(["tam (one)", "tam (two)", "swh"]);
  });

  it("gives the whole folder when the folders are named alike too", () => {
    expect(
      toldApart([
        { name: "tam", source: "/a/tam/tam.fwdata" },
        { name: "tam", source: "/b/tam/tam.fwdata" },
      ]),
    ).toEqual(["tam (/a/tam)", "tam (/b/tam)"]);
  });
});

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

  it("shows an unpacked backup by its file name, without the hash of its folder", () => {
    expect(
      toldApart([
        { name: "Tamil", source: "/fw/Projects/Tamil/Tamil.fwdata" },
        { name: "Tamil", source: "/s/backups/Tamil 2026-01-05 1030-0123456789ab/Tamil.fwdata" },
      ]),
    ).toEqual(["Tamil (Tamil)", "Tamil (Tamil 2026-01-05 1030)"]);
    const twins = toldApart([
      { name: "tam", source: "/s/backups/tam-0123456789ab/tam.fwdata" },
      { name: "tam", source: "/s/backups/tam-ba9876543210/tam.fwdata" },
    ]);
    expect(twins).toEqual(["tam (/s/backups/tam) 1", "tam (/s/backups/tam) 2"]);
  });
});

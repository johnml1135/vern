import { cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { ProjectIndex } from "../src/index.ts";
import { fixtures } from "./helpers.ts";

async function build(file: string): Promise<ProjectIndex> {
  const dir = mkdtempSync(join(tmpdir(), "vern-guide-"));
  mkdirSync(join(dir, "WritingSystemStore"));
  const fwdata = join(dir, "P.fwdata");
  cpSync(join(fixtures, "guide", file), fwdata);
  return ProjectIndex.build(fwdata);
}

describe("guide()", () => {
  test("reads the Grammar Guide list, its items depth-first and their discussion", async () => {
    const g = (await build("Guide.fwdata.xml")).guide();
    expect(g?.name).toEqual({ en: "Grammar Guide" });
    expect(g?.items.map((i) => [i.abbreviation, i.depth, i.parentId ? "sub" : "top"])).toEqual([
      ["GDR-1", 1, "top"],
      ["GDR-2", 2, "sub"],
    ]);
    const part = g?.items[0];
    expect(part?.paragraphs.map((p) => p.style)).toEqual(["Heading 3", "Normal"]);
    expect(part?.paragraphs[1]?.runs[0]).toEqual({
      ws: "en",
      text: "Outline.",
      attrs: { bold: "on" },
    });
    expect(part?.paragraphs[1]?.runs[4]?.attrs?.namedStyle).toBe("Hyperlink");
    // A paragraph with no StyleRules has no style.
    expect(g?.items[1]?.paragraphs.at(-1)?.style).toBeUndefined();
  });

  test("is undefined when the project has no Grammar Guide list", async () => {
    expect((await build("../Demo/Demo.fwdata.xml")).guide()).toBeUndefined();
  });
});

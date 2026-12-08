import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ProjectIndex } from "@vern/fieldworks";
import { parse } from "@vern/fwmd";
import { afterEach, expect, test } from "vitest";
import { guideReferences } from "./guide-references.ts";

const fixture = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../fieldworks/test/fixtures/Demo/Demo.fwdata.xml",
);

// A copy under tmp: the fixture, like any project, is never opened in place.
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function demoIndex(): Promise<ProjectIndex> {
  const dir = mkdtempSync(join(tmpdir(), "vern-refs-"));
  dirs.push(dir);
  mkdirSync(join(dir, "WritingSystemStore"));
  const fwdata = join(dir, "P.fwdata");
  cpSync(fixture, fwdata);
  return ProjectIndex.build(fwdata);
}

const T = "70000000-0000-0000-0000-000000000001";
const SEG = "73000000-0000-0000-0000-000000000002";

test("links to a text and a segment become read-only references; other links are skipped", async () => {
  const doc = parse(
    [
      `Text [t](/objects/${T}){.name guid=${T}}.`,
      "",
      `Example [(1)](/texts/First/1.2){.example guid=${SEG}}.`,
      "",
      "Entry [x](/objects/00000000-0000-0000-0000-00000000dead){.name guid=00000000-0000-0000-0000-00000000dead}.",
      "",
    ].join("\n"),
  );
  const refs = guideReferences(doc, await demoIndex());
  expect(Object.keys(refs ?? {}).sort()).toEqual([T, SEG].sort());
  expect(refs?.[T]?.source).toBe("First text");
  expect(refs?.[SEG]?.source).toBe("First text, paragraph 1, segment 2");
  expect(refs?.[SEG]?.paragraphs[0]?.runs.map((r) => r.text)).toEqual(["and", " bamu"]);
});

test("without a project there are no references", () => {
  expect(guideReferences(parse("x\n"), undefined)).toBeUndefined();
});

test("a guid linked in two letter cases is one reference", async () => {
  const doc = parse(
    `[a](/objects/${T}){.name guid=${T}} [b](/objects/${T}){.name guid=${T.toUpperCase()}}\n`,
  );
  expect(Object.keys(guideReferences(doc, await demoIndex()) ?? {})).toEqual([T]);
});

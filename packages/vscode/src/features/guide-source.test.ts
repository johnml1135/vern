import { cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ProjectIndex } from "@vern/fieldworks";
import { canonicalize, GDR_TABLE_STYLES, validate } from "@vern/fwmd";
import { describe, expect, test } from "vitest";
import { guideNodes, itemText, partText, projectOf } from "./guide-source.ts";

const fixture = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../fieldworks/test/fixtures/guide/Guide.fwdata.xml",
);

async function indexOf(file: string): Promise<ProjectIndex> {
  const dir = mkdtempSync(join(tmpdir(), "vern-gs-"));
  mkdirSync(join(dir, "WritingSystemStore"));
  const fwdata = join(dir, "P.fwdata");
  cpSync(file, fwdata);
  return ProjectIndex.build(fwdata);
}

const opts = { tableStyles: GDR_TABLE_STYLES };

describe("guide as fwmd", () => {
  test("a section is a canonical file; a Guide fence becomes one block", async () => {
    const ix = await indexOf(fixture);
    const guide = ix.guide();
    if (!guide) throw new Error("no guide");
    const project = projectOf(ix);
    const text = itemText(guide, guide.items[1]?.id ?? "", project) ?? "";
    expect(text).toContain("## GDR-2 Nasal assimilation");
    expect(text).toContain(
      "```motif-query\nid: nasal-forms\nrun: motif query forms --where kind=alternate\n```",
    );
    expect(text).toContain("An item with no style at all.");
    expect(validate(text, opts).filter((f) => f.severity === "error")).toEqual([]);
    expect(canonicalize(text, opts)).toBe(text);
  });

  test("a part carries its sections; runs keep bold, ws and the object link", async () => {
    const ix = await indexOf(fixture);
    const guide = ix.guide();
    if (!guide) throw new Error("no guide");
    const text = partText(guide, guide.items[0]?.id ?? "", projectOf(ix)) ?? "";
    expect(text).toMatch(/^---\nfwmd: 1\n/);
    expect(text).toContain("# GDR-1 Phonology");
    expect(text.indexOf("## GDR-2")).toBeGreaterThan(text.indexOf("# GDR-1"));
    expect(text).toContain("[N-]{.v}");
    expect(text).toContain("[palit](/objects/7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d)");
    expect(text).toContain("[Outline.]{bold=on}");
    expect(validate(text, opts).filter((f) => f.severity === "error")).toEqual([]);
    expect(guideNodes(guide, "en").map((n) => [n.abbreviation, n.level])).toEqual([
      ["GDR-1", 1],
      ["GDR-2", 2],
    ]);
  });
});

// The real tam Guide, from a COPY made under /tmp/claude-1000/vern-live (L12). Skipped without it.
const live = process.env.VERN_TEST_TAM_FWDATA;
describe.skipIf(!live)("live: tam Guide", () => {
  test("every section reads with no fwmd error", async () => {
    const ix = await indexOf(live as string);
    const guide = ix.guide();
    expect(guide).toBeDefined();
    const items = guide?.items ?? [];
    expect(items.length).toBeGreaterThan(0);
    const project = projectOf(ix);
    const bad: string[] = [];
    for (const it of items) {
      const text = itemText(guide as NonNullable<typeof guide>, it.id, project) ?? "";
      const errors = validate(text, opts).filter((f) => f.severity === "error");
      if (errors.length)
        bad.push(
          `${it.abbreviation}: ${errors.map((e) => `${e.id}@${e.range.start.line + 1}`).join(", ")}`,
        );
    }
    console.log(`tam Guide: ${items.length} items, ${bad.length} with errors`, bad);
    expect(bad).toEqual([]);
  });
});

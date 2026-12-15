import { cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ProjectIndex } from "@vern/fieldworks";
import { parse, serialize } from "@vern/fwmd";
import { indonesianWs, membaca } from "@vern/ui/sample";
import { describe, expect, test } from "vitest";
import { linkItems, linkMarkupOf, wireAnalyses } from "./fwmd-pickers.ts";
import { projectOf } from "./guide-source.ts";

const fixture = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../fieldworks/test/fixtures/guide/Guide.fwdata.xml",
);

describe("live editor picker requests", () => {
  test("link items come from the index and the markup round-trips through the writer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-pk-"));
    mkdirSync(join(dir, "WritingSystemStore"));
    cpSync(fixture, join(dir, "P.fwdata"));
    const ix = await ProjectIndex.build(join(dir, "P.fwdata"));
    const project = projectOf(ix);
    const items = linkItems(ix, project, "");
    expect(items.length).toBeGreaterThan(1);
    const first = items[0];
    if (!first) throw new Error("no items");
    const markup = linkMarkupOf(ix, project, first.guid);
    expect(markup).toContain(`(/objects/${first.guid})`);
    expect(linkMarkupOf(ix, project, "no-such-guid")).toBeUndefined();
    const text = `---\nfwmd: 1\n---\n\nSee ${markup}.\n`;
    expect(serialize(parse(text, {}), { project })).toBe(text);
  });

  test("an analysis is listed as interlinear rows with the tier words it would write", () => {
    const [first] = wireAnalyses(membaca, indonesianWs, undefined);
    expect(first?.tab).toBe("A1");
    expect(first?.rows.map((r) => r.label)).toEqual([
      "Morphemes",
      "Lex. Entries",
      "Lex. Gloss",
      "Lex. Gram. Info.",
    ]);
    expect(first?.tiers.ge).toBe("AV-read");
  });
});

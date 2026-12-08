import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkInterlinears, guideExportToDocument, isGuideExport, parse } from "../src/index.ts";

// A real Guide export, kept outside the repository (licensing is undecided): never commit it or quote it here.
// Set VERN_GUIDE_FIXTURE to another path; the tests skip when the file is absent.
const path =
  process.env.VERN_GUIDE_FIXTURE ?? "/home/johnm/work/vern-notes/fixtures/guide-tam.fwmd";
const present = existsSync(path);

describe.skipIf(!present)("local real Guide export", () => {
  const text = present ? readFileSync(path, "utf8") : "";
  const doc = () =>
    parse(guideExportToDocument(text), {
      tableStyles: { header: "GDR Table Header", row: "GDR Table Row" },
    });

  it("is a multi-section export that reads with no finding", () => {
    expect(isGuideExport(text)).toBe(true);
    expect(doc().findings).toEqual([]);
  });

  it("keeps its examples and query blocks, and the pure interlinear checks find nothing", async () => {
    const d = doc();
    expect(d.blocks.filter((b) => b.kind === "interlinear").length).toBeGreaterThan(0);
    expect(d.blocks.filter((b) => b.kind === "fence").length).toBeGreaterThan(0);
    const checks = await checkInterlinears(d, { unavailable: "no-project" });
    expect(checks.interlinears.flatMap((i) => i.findings)).toEqual([]);
  });
});

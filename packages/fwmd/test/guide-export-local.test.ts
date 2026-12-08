import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  checkInterlinears,
  isGuideExport,
  parseGuideExport,
  splitGuideExport,
} from "../src/index.ts";

// Reads a real Guide export that is kept outside the repository (licensing is undecided): never commit it or quote
// it here. Run with VERN_GUIDE_FIXTURE=/path/to/export.fwmd; skipped when unset or missing.
// VERN_GUIDE_SECTIONS=<n> (optional) also asserts the section count.
const path = process.env.VERN_GUIDE_FIXTURE;
const present = !!path && existsSync(path);

describe.skipIf(!present)("local real Guide export", () => {
  const text = present && path ? readFileSync(path, "utf8") : "";
  const doc = () =>
    parseGuideExport(text, { tableStyles: { header: "GDR Table Header", row: "GDR Table Row" } });

  it("is a multi-section export that reads with no finding", () => {
    expect(isGuideExport(text)).toBe(true);
    const n = process.env.VERN_GUIDE_SECTIONS;
    if (n) expect(splitGuideExport(text)).toHaveLength(Number(n));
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

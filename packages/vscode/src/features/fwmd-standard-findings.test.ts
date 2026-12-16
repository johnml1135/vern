// The standard's checker beside vern's own Guide checks (#319): what is left out is exactly what vern reports.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "@vern/fwmd";
import { check } from "markdown-it-fwmd/check";
import { describe, expect, it } from "vitest";
import { MAX_STANDARD_FINDINGS, newFindings, REPORTED_BY_VERN } from "./fwmd-standard-findings.ts";

const dir = join(dirname(fileURLToPath(import.meta.url)), "../../../fwmd/test/fwmd-fixtures");
const fixtures = readdirSync(dir).filter((n) => n !== "VENDORED.md");
const text = (n: string) => readFileSync(join(dir, n, "input.md"), "utf8");

describe("the standard's findings that vern does not already report", () => {
  it("leaves out a code only if vern reports it, on the standard's own fixtures", () => {
    const standard = new Set<string>();
    const vern = new Set<string>();
    for (const n of fixtures) {
      for (const d of check(text(n))) standard.add(d.code);
      for (const f of parse(text(n)).findings) vern.add(f.id);
    }
    for (const code of standard) expect(vern.has(code), code).toBe(REPORTED_BY_VERN.has(code));
    // Every listed code is one the fixtures exercise, so the list cannot hold a stale name.
    for (const code of REPORTED_BY_VERN) expect(standard.has(code), code).toBe(true);
  });

  it("keeps the bad keyboard and the bad guid, which only the standard checks", () => {
    const kept = fixtures.flatMap((n) => newFindings(check(text(n))).map((d) => d.code));
    expect(new Set(kept)).toEqual(new Set(["fwmd.ws.bad-keyboard", "fwmd.link.bad-guid"]));
  });

  it("shows the most serious findings first and at most a few hundred", () => {
    const many = Array.from({ length: MAX_STANDARD_FINDINGS + 50 }, (_, i) => ({
      code: "fwmd.ws.bad-keyboard",
      severity: i === MAX_STANDARD_FINDINGS + 10 ? ("error" as const) : ("warning" as const),
      message: "m",
      line: i + 1,
    }));
    const out = newFindings(many);
    expect(out).toHaveLength(MAX_STANDARD_FINDINGS);
    expect(out[0]?.severity).toBe("error");
  });
});

// The FWMD standard's fixtures (fwmd-fixtures/VENDORED.md: one pinned commit, l0 to l3) run against @vern/fwmd (#318).
// Check parity: the same `fwmd.*` code, severity and line as the standard's expected-errors.json. A fixture vern does
// not meet is a named gap with its reason and its actual answer in fwmd-conformance-gaps.json; a gap that passes, or
// answers differently, fails the run, so the list cannot go stale. Render parity (the preview's HTML against expected.html) is in packages/ui.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GDR_TABLE_STYLES, parse } from "../src/index.ts";

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, "fwmd-fixtures");
const gaps = JSON.parse(readFileSync(join(here, "fwmd-conformance-gaps.json"), "utf8")) as {
  check: Record<string, { reason: string; actual: Row[] }>;
};

interface Row {
  severity: string;
  code: string;
  line: number;
}

// FWMD reports an unsupported version on line 1, vern on the `fwmd:` line (VENDORED.md); only the code is compared.
// The standard's rows also carry column and endColumn (token-level rules); @vern/fwmd's findings have ranges, not columns.
const norm = (xs: Row[]) =>
  xs.map((x) => ({
    severity: x.severity,
    code: x.code,
    line: x.code === "fwmd.version.unsupported" ? 0 : x.line,
  }));

const names = readdirSync(dir).filter((n) => /^l[0-3]-/.test(n));

describe("FWMD fixtures: check parity for the fwmd.* codes", () => {
  it("has every level", () => {
    for (const level of ["l0", "l1", "l2", "l3"])
      expect(
        names.some((n) => n.startsWith(`${level}-`)),
        level,
      ).toBe(true);
  });
  for (const name of names) {
    const expected = join(dir, name, "expected-errors.json");
    const want: Row[] = existsSync(expected) ? JSON.parse(readFileSync(expected, "utf8")) : [];
    const got = parse(readFileSync(join(dir, name, "input.md"), "utf8"), {
      tableStyles: GDR_TABLE_STYLES,
    })
      .findings.filter((f) => f.id.startsWith("fwmd."))
      .map((f) => ({ severity: f.severity, code: f.id, line: f.range.start.line + 1 }));
    const same = JSON.stringify(norm(got)) === JSON.stringify(norm(want));
    const gap = gaps.check[name];
    if (gap !== undefined)
      it(`${name}: known gap (${gap.reason})`, () => {
        expect(same, "this gap now passes: remove it from fwmd-conformance-gaps.json").toBe(false);
        // A gap that turns into a different wrong answer fails too: the answer is pinned.
        expect(norm(got)).toEqual(gap.actual);
      });
    else
      it(name, () => {
        expect(norm(got)).toEqual(norm(want));
      });
  }
  it("names no gap for a fixture that is not there", () => {
    for (const n of Object.keys(gaps.check)) expect(names, n).toContain(n);
  });
});

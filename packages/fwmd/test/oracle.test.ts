// Optional oracle: Motif's `fwmd` CLI (textediting/tools/fwmd) is the reference implementation.
// Set FWMD_BIN to a built `fwmd` executable to compare its `format` output with ours. Skipped otherwise.
// Motif is not built here: the binary comes from the environment.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { canonicalize } from "../src/index.ts";
import { loadCases, STANDARD_FRONT_MATTER } from "./fixtures.ts";

const bin = process.env.FWMD_BIN;
const here = dirname(fileURLToPath(import.meta.url));

const format = (text: string): string =>
  execFileSync(bin as string, ["format", "-"], { input: text, encoding: "utf8" });

describe.skipIf(!bin)("oracle: fwmd format (Motif)", () => {
  const guides = readdirSync(join(here, "guides")).filter(
    (f) => f.endsWith(".fw.md") && !readFileSync(join(here, "guides", f), "utf8").includes("|---|"),
  );
  for (const f of guides) {
    it(`guide sample ${f}`, () => {
      const text = readFileSync(join(here, "guides", f), "utf8");
      expect(canonicalize(text)).toBe(format(text));
    });
  }
  const plain = loadCases().filter(
    (c) =>
      c.markdown !== undefined &&
      !c.project &&
      !c.options &&
      !c.mode &&
      c.frontMatter === undefined &&
      !(c.findings ?? []).some((x) => (x.severity ?? "error") === "error") &&
      !/\|---/.test(c.markdown),
  );
  for (const c of plain) {
    it(`${c.file} | ${c.name}`, () => {
      const text = STANDARD_FRONT_MATTER + (c.markdown ?? "");
      expect(canonicalize(text)).toBe(format(text));
    });
  }
});

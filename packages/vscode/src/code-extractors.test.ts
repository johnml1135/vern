import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyGrammars, extractBundleOptions } from "../build-grammars.mjs";

/**
 * Proves the same path the extension takes: the extractors are bundled by esbuild (CJS, node22, as in
 * build.mjs) and read the WASM files copied to `<ext>/dist/grammars`, not node_modules.
 */
describe("code extractors from the extension bundle", () => {
  let tmp: string;
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), "vern-code-"));
  });
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it("loads every grammar from dist/grammars and extracts", async () => {
    copyGrammars(join(tmp, "dist"));
    await build({
      entryPoints: [join(import.meta.dirname, "code-extractors.ts")],
      outfile: join(tmp, "dist", "bundle.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      external: ["vscode"],
      ...extractBundleOptions,
    });
    const driver = join(tmp, "driver.cjs");
    writeFileSync(
      driver,
      `const { loadCodeExtractors } = require("./dist/bundle.cjs");
const set = loadCodeExtractors(__dirname);
Promise.all(["typescript", "javascript", "python", "csharp", "rust"].map(async (k) => [k, await set.get(k)])).then((all) => {
  const ex = Object.fromEntries(all);
  const src = { typescript: '// a note here\\nconst s = "two words";', javascript: "/* a note */", python: '# a note here\\nx = "two words"', csharp: '// a note here\\nvar s = "two words";', rust: '// a note here\\nlet s = "two words";' };
  const out = {};
  for (const [k, v] of Object.entries(src)) out[k] = ex[k].extract(v).spans.map((s) => s.text);
  console.log(JSON.stringify(out));
}).catch((e) => { console.error(e); process.exit(1); });
`,
    );
    const out = execFileSync(process.execPath, [driver], { cwd: tmp, encoding: "utf8" });
    expect(JSON.parse(out)).toEqual({
      typescript: ["a note here", "two words"],
      javascript: ["a note"],
      python: ["a note here", "two words"],
      csharp: ["a note here", "two words"],
      rust: ["a note here", "two words"],
    });
  }, 60_000);
});

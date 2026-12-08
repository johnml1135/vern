import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, describe, expect, it } from "vitest";
import { extractBundleOptions } from "../build-grammars.mjs";

/**
 * jsonc-parser's UMD "main" has dynamic requires that fail when bundled to CJS; the alias in
 * `extractBundleOptions` must point it at the ESM build. This bundles jsonExtractor the way build.mjs
 * does and runs it, so a broken alias fails here and not at the first user.
 */
describe("jsonExtractor from a CJS bundle", () => {
  const tmp = mkdtempSync(join(tmpdir(), "vern-json-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it("bundles with extractBundleOptions and extracts", async () => {
    const entry = join(tmp, "entry.ts");
    writeFileSync(
      entry,
      `import { jsonExtractor } from ${JSON.stringify(join(import.meta.dirname, "../../extract/src/index.ts"))};
console.log(JSON.stringify(jsonExtractor.extract('{"a": "Hello there world"}').spans.map((s) => s.text)));
`,
    );
    const outfile = join(tmp, "bundle.cjs");
    await build({
      entryPoints: [entry],
      outfile,
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      external: ["vscode"],
      ...extractBundleOptions,
    });
    const out = execFileSync(process.execPath, [outfile], { encoding: "utf8" });
    expect(JSON.parse(out)).toEqual(["Hello there world"]);
  }, 60_000);

  it("fails to run without the alias (the test has teeth)", async () => {
    const entry = join(tmp, "entry2.ts");
    writeFileSync(entry, `import { visit } from "jsonc-parser"; console.log(typeof visit);`);
    const outfile = join(tmp, "noalias.cjs");
    await build({
      entryPoints: [entry],
      outfile,
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      logLevel: "silent",
      absWorkingDir: join(import.meta.dirname, ".."),
    }).catch(() => undefined);
    let failed = false;
    try {
      execFileSync(process.execPath, [outfile], { encoding: "utf8", stdio: "pipe" });
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
  }, 60_000);
});

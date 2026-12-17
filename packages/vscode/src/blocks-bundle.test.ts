import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, describe, expect, it } from "vitest";
import { extractBundleOptions } from "../build-grammars.mjs";

/**
 * Verifies `@vern/extract`'s block API (including `markdown-it`) and `src/extension.ts` bundle
 * cleanly to CJS via `esbuild` with `extractBundleOptions` (no missing module / CJS-ESM crash).
 */
describe("markdown-it and block API from a CJS bundle", () => {
  const tmp = mkdtempSync(join(tmpdir(), "vern-blocks-bundle-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it("bundles @vern/extract block API with markdown-it and reads blocks in Node", async () => {
    const entry = join(tmp, "entry.ts");
    writeFileSync(
      entry,
      `import {
  blockFormatOf,
  drive,
  fwmdExtractor,
  readBlock,
  scanBlocks,
  stringSource,
} from ${JSON.stringify(join(import.meta.dirname, "../../extract/src/index.ts"))};

const text = "---\\nfwmd: 1\\nvernacular: ta\\n---\\n\\n[மரம்]{.v}\\n";
(async () => {
  const source = stringSource(text);
  const outline = await drive(scanBlocks(source, blockFormatOf(fwmdExtractor)));
  const idx = outline ? outline.indexAt(text.indexOf("மரம்")) : -1;
  const reading = idx >= 0 && outline ? readBlock(source, outline, idx) : undefined;
  console.log(JSON.stringify(reading?.spans.map((s) => s.text) ?? []));
})();
`,
    );
    const outfile = join(tmp, "blocks.cjs");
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
    expect(JSON.parse(out)).toEqual(["மரம்"]);
  }, 60_000);

  it("bundles src/extension.ts into CJS with extractBundleOptions", async () => {
    const outfile = join(tmp, "extension.cjs");
    const result = await build({
      entryPoints: [join(import.meta.dirname, "extension.ts")],
      outfile,
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      external: ["vscode"],
      ...extractBundleOptions,
    });
    expect(result.errors).toEqual([]);
  }, 60_000);
});

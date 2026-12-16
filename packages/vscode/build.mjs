import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { build } from "esbuild";
import { copyGrammars, extractBundleOptions } from "./build-grammars.mjs";

const tests = process.argv.includes("--tests");

if (tests) {
  // test/suite: the extension-host tests on test/workspace; test/integration: the real-sized suite (#218).
  for (const [dir, outdir] of [
    ["test/suite", "dist/test"],
    ["test/integration", "dist/test-integration"],
  ]) {
    await build({
      entryPoints: readdirSync(dir)
        .filter((f) => f.endsWith(".test.ts"))
        .map((f) => `${dir}/${f}`),
      outdir,
      outExtension: { ".js": ".cjs" },
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      // playwright-core drives the live editor's webview over CDP (test/suite/webview-driver.ts); it cannot be bundled.
      external: ["vscode", "playwright-core"],
      ...extractBundleOptions,
      sourcemap: true,
    });
  }
} else {
  // The extension reads the pin at runtime to know which binary to download.
  mkdirSync("dist", { recursive: true });
  copyFileSync("../../pangloss.pin.json", "dist/pangloss.pin.json");
  copyFileSync("../../vern-sample.pin.json", "dist/vern-sample.pin.json");
  // Tree-sitter WASM for the code extractors; esbuild cannot bundle .wasm usefully, so ship the files.
  copyGrammars("dist");
  copyFileSync("../../THIRD-PARTY-NOTICES.md", "dist/THIRD-PARTY-NOTICES.md");
  // The worker thread that reads a very large Guide off the extension host (#264).
  await build({
    entryPoints: ["src/features/guide-large-worker.ts"],
    outfile: "dist/guide-worker.cjs",
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    sourcemap: true,
  });
  // The worker thread that runs the standard's check() for the live editor off the extension host (#319).
  await build({
    entryPoints: ["src/features/fwmd-standard-check-worker.ts"],
    outfile: "dist/fwmd-check-worker.cjs",
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    sourcemap: true,
  });
  await build({
    entryPoints: ["src/extension.ts"],
    outfile: "dist/extension.cjs",
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    // playwright-core drives the live editor's webview over CDP (test/suite/webview-driver.ts); it cannot be bundled.
    external: ["vscode", "playwright-core"],
    ...extractBundleOptions,
    sourcemap: true,
  });
}

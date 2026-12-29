import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { build } from "esbuild";
import { copyGrammars, copyUsfmStylesheets, extractBundleOptions } from "./build-grammars.mjs";

const tests = process.argv.includes("--tests");

if (tests) {
  // test/suite: the extension-host tests on test/workspace; test/integration: the real-sized suite (#218).
  for (const [dir, outdir] of [
    ["test/suite", "dist/test"],
    ["test/integration", "dist/test-integration"],
  ]) {
    copyUsfmStylesheets(outdir);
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
      external: ["vscode"],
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
  copyUsfmStylesheets("dist");
  copyFileSync("../../THIRD-PARTY-NOTICES.md", "dist/THIRD-PARTY-NOTICES.md");
  await Promise.all([
    build({
      entryPoints: ["src/extension.ts"],
      outfile: "dist/extension.cjs",
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      external: ["vscode"],
      ...extractBundleOptions,
      sourcemap: true,
    }),
    build({
      entryPoints: ["src/fwmd/check-worker.ts"],
      outfile: "dist/check-worker.cjs",
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      sourcemap: true,
    }),
    build({
      entryPoints: ["src/fwmd/webview/main.ts"],
      outfile: "dist/webview.js",
      bundle: true,
      platform: "browser",
      format: "iife",
      target: "es2022",
      sourcemap: true,
    }),
    build({
      entryPoints: ["src/fwmd/webview/preview.ts"],
      outfile: "dist/fwmd-preview.js",
      bundle: true,
      platform: "browser",
      format: "iife",
      target: "es2022",
      sourcemap: true,
    }),
  ]);
}

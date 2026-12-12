import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { build } from "esbuild";
import { copyGrammars, extractBundleOptions } from "./build-grammars.mjs";

const tests = process.argv.includes("--tests");

if (tests) {
  await build({
    entryPoints: readdirSync("test/suite")
      .filter((f) => f.endsWith(".test.ts"))
      .map((f) => `test/suite/${f}`),
    outdir: "dist/test",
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
} else {
  // The extension reads the pin at runtime to know which binary to download.
  mkdirSync("dist", { recursive: true });
  copyFileSync("../../pangloss.pin.json", "dist/pangloss.pin.json");
  copyFileSync("../../vern-sample.pin.json", "dist/vern-sample.pin.json");
  // Tree-sitter WASM for the code extractors; esbuild cannot bundle .wasm usefully, so ship the files.
  copyGrammars("dist");
  copyFileSync("../../THIRD-PARTY-NOTICES.md", "dist/THIRD-PARTY-NOTICES.md");
  await build({
    entryPoints: ["src/extension.ts"],
    outfile: "dist/extension.cjs",
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["vscode"],
    ...extractBundleOptions,
    sourcemap: true,
  });
}

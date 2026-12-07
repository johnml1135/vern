import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { build } from "esbuild";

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
    external: ["vscode"],
    sourcemap: true,
  });
} else {
  // The extension reads the pin at runtime to know which binary to download.
  mkdirSync("dist", { recursive: true });
  copyFileSync("../../pangloss.pin.json", "dist/pangloss.pin.json");
  await build({
    entryPoints: ["src/extension.ts"],
    outfile: "dist/extension.cjs",
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["vscode"],
    sourcemap: true,
  });
}

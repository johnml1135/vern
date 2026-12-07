import { build } from "esbuild";

const tests = process.argv.includes("--tests");

if (tests) {
  await build({
    entryPoints: ["test/suite/extension.test.ts"],
    outfile: "dist/test/extension.test.cjs",
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["vscode"],
    sourcemap: true,
  });
} else {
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

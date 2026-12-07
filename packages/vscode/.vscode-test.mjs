import { defineConfig } from "@vscode/test-cli";

export default defineConfig({
  files: "dist/test/*.test.cjs",
  version: "stable",
  workspaceFolder: "./test/workspace",
  launchArgs: ["--disable-extensions"],
  mocha: { ui: "tdd", timeout: 30_000 },
});

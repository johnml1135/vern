import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@vscode/test-cli";

export default defineConfig({
  files: "dist/test/*.test.cjs",
  version: "stable",
  // vern, and a stand-in for the live Guide editor (a custom editor with its viewType) for test/suite/shown.test.ts.
  extensionDevelopmentPath: [".", "./test/shown-editor-ext"],
  workspaceFolder: "./test/workspace",
  // An empty user scope: the real ~/.pangloss must not change a result.
  env: { VERN_USER_CONFIG_ROOT: mkdtempSync(join(tmpdir(), "vern-user-")) },
  launchArgs: ["--disable-extensions"],
  mocha: { ui: "tdd", timeout: 30_000 },
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@vscode/test-cli";
import { ensureVSCode } from "../../scripts/vscode-cache.mjs";

export default defineConfig({
  files: "dist/test/*.test.cjs",
  // One copy per version for the whole machine (#657).
  useInstallation: { fromPath: await ensureVSCode("stable") },
  workspaceFolder: "./test/workspace",
  // An empty user scope: the real ~/.pangloss must not change a result.
  env: {
    VERN_USER_CONFIG_ROOT: mkdtempSync(join(tmpdir(), "vern-user-")),
  },
  launchArgs: [
    "--disable-extensions",
    // Pictures show Vern's storage paths: a neutral folder keeps the machine's own paths out of them.
    ...(process.env.VERN_TEST_USER_DATA
      ? [`--user-data-dir=${process.env.VERN_TEST_USER_DATA}`]
      : []),
  ],
  mocha: { ui: "tdd", timeout: 30_000 },
});

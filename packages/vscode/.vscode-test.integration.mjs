import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@vscode/test-cli";

// The integration suite (#218): a real-sized workspace the fixture script made, not test/workspace.
// Run it with `npm run test:integration` from the repo root (scripts/integration.mjs prepares the workspace and the env).
const workspace = process.env.VERN_INTEGRATION_WORKSPACE;
if (!workspace) {
  throw new Error(
    "VERN_INTEGRATION_WORKSPACE is not set: run `npm run test:integration` at the repo root.",
  );
}

// The live editor's picker test drives its real webview over the DevTools protocol (test/suite/webview-driver.ts).
const cdpPort = 20_000 + Math.floor(Math.random() * 20_000);

export default defineConfig({
  files: "dist/test-integration/*.test.cjs",
  version: "stable",
  workspaceFolder: workspace,
  // An empty user scope: the real ~/.pangloss must not change a result.
  env: {
    VERN_USER_CONFIG_ROOT: mkdtempSync(join(tmpdir(), "vern-user-")),
    VERN_CDP_PORT: String(cdpPort),
  },
  launchArgs: ["--disable-extensions", `--remote-debugging-port=${cdpPort}`],
  mocha: {
    ui: "tdd",
    timeout: 600_000,
    // A local run of one test: VERN_INTEGRATION_GREP="suggest refused". CI runs them all.
    ...(process.env.VERN_INTEGRATION_GREP ? { grep: process.env.VERN_INTEGRATION_GREP } : {}),
  },
});

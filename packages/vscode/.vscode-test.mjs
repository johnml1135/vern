import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@vscode/test-cli";

// The live Guide editor's test drives its real webview over the Chrome DevTools Protocol (test/suite/webview-driver.ts):
// VS Code's renderer listens on a random local port the extension host's tests read from VERN_CDP_PORT.
const cdpPort = 20_000 + Math.floor(Math.random() * 20_000);

export default defineConfig({
  files: "dist/test/*.test.cjs",
  version: "stable",
  workspaceFolder: "./test/workspace",
  // An empty user scope: the real ~/.pangloss must not change a result.
  env: {
    VERN_USER_CONFIG_ROOT: mkdtempSync(join(tmpdir(), "vern-user-")),
    VERN_CDP_PORT: String(cdpPort),
  },
  launchArgs: [
    "--disable-extensions",
    `--remote-debugging-port=${cdpPort}`,
    // Chromium throttles the webview timers in some xvfb launches (#439); this flag alone removes the ~1 s delay.
    "--disable-background-timer-throttling",
    // Pictures show Vern's storage paths: a neutral folder keeps the machine's own paths out of them.
    ...(process.env.VERN_TEST_USER_DATA
      ? [`--user-data-dir=${process.env.VERN_TEST_USER_DATA}`]
      : []),
  ],
  mocha: { ui: "tdd", timeout: 30_000 },
});

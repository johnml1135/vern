import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@vscode/test-cli";
import { ensureVSCode } from "../../scripts/vscode-cache.mjs";

// The integration suite (#218): a real-sized workspace the fixture script made, not test/workspace.
// Run it with `npm run test:integration` from the repo root (scripts/integration.mjs prepares the workspace and the env).
const workspace = process.env.VERN_INTEGRATION_WORKSPACE;
if (!workspace) {
  throw new Error(
    "VERN_INTEGRATION_WORKSPACE is not set: run `npm run test:integration` at the repo root.",
  );
}

// FieldWorks Markdown, built from its pinned commit by scripts/fetch-fwmd.mjs. Only the FWMD suite runs beside it:
// it takes over `.fw.md` files, which would change what the other suites open. Unset (scripts/screenshots.mjs), there
// is no FWMD window; scripts/integration.mjs always sets it and fails when that suite did not run.
const fwmd = process.env.VERN_INTEGRATION_FWMD;

const suite = {
  // One copy per version for the whole machine (#657).
  useInstallation: { fromPath: await ensureVSCode("stable") },
  workspaceFolder: workspace,
  // An empty user scope: the real ~/.pangloss must not change a result.
  env: {
    VERN_USER_CONFIG_ROOT: mkdtempSync(join(tmpdir(), "vern-user-")),
  },
  launchArgs: ["--disable-extensions"],
  mocha: {
    ui: "tdd",
    timeout: 600_000,
    // A local run of one test: VERN_INTEGRATION_GREP="suggest refused". CI runs them all.
    ...(process.env.VERN_INTEGRATION_GREP ? { grep: process.env.VERN_INTEGRATION_GREP } : {}),
  },
};

export default defineConfig([
  // The debugging port is how a test reads what a webview says (vern#707).
  {
    ...suite,
    label: "main",
    files: "dist/test-integration/!(fwmd-*|upgrade-*).test.cjs",
    launchArgs: [
      ...suite.launchArgs,
      ...(process.env.VERN_INTEGRATION_CDP_PORT
        ? [`--remote-debugging-port=${process.env.VERN_INTEGRATION_CDP_PORT}`]
        : []),
    ],
  },
  // What a person with 0.4.0 word lists sees. Its own user data, so no project is chosen and nothing was told before;
  // pressing a notification's button needs the window's debugging port.
  // Without that port (scripts/screenshots.mjs) there is no such window.
  ...(process.env.VERN_INTEGRATION_CDP_PORT
    ? [
        {
          ...suite,
          label: "upgrade",
          files: "dist/test-integration/upgrade-*.test.cjs",
          launchArgs: [
            ...suite.launchArgs,
            `--user-data-dir=${mkdtempSync(join(tmpdir(), "vern-upgrade-"))}`,
            `--remote-debugging-port=${process.env.VERN_INTEGRATION_CDP_PORT}`,
          ],
        },
      ]
    : []),
  ...(fwmd
    ? [
        {
          ...suite,
          label: "fwmd",
          files: "dist/test-integration/fwmd-*.test.cjs",
          extensionDevelopmentPath: [fileURLToPath(new URL(".", import.meta.url)), fwmd],
          // Typing and right-clicking in the Rich editor's webview (#569) need the window's debugging port.
          launchArgs: [
            ...suite.launchArgs,
            `--remote-debugging-port=${process.env.VERN_INTEGRATION_CDP_PORT}`,
          ],
        },
      ]
    : []),
]);

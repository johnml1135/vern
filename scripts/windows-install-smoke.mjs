// Install test for a built vsix on plain VS Code (issue #17): downloads VS Code with @vscode/test-electron,
// installs the vsix with `code --install-extension` into an isolated extensions dir, starts VS Code on that
// dir and runs scripts/windows-install-smoke/suite.cjs (extension activates, its commands are registered,
// the bundled pinned PanGloss binary starts and reports the version in pangloss.pin.json).
// Usage: node scripts/windows-install-smoke.mjs <vsix> <target, e.g. win32-x64>
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  downloadAndUnzipVSCode,
  resolveCliArgsFromVSCodeExecutablePath,
  runTests,
} from "@vscode/test-electron";

const [vsixArg, target] = process.argv.slice(2);
if (!vsixArg || !target) {
  console.error("usage: node scripts/windows-install-smoke.mjs <vsix> <target>");
  process.exit(2);
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const vsix = resolve(vsixArg);
const pin = JSON.parse(readFileSync(join(root, "pangloss.pin.json"), "utf8"));
const asset = pin.assets[target];
if (!asset) {
  console.error(`no pinned asset for ${target}`);
  process.exit(1);
}

const work = mkdtempSync(join(tmpdir(), "vern-install-"));
const extensionsDir = join(work, "extensions");
const userDataDir = join(work, "user-data");

const exe = await downloadAndUnzipVSCode({ version: "stable", cachePath: join(work, "vscode") });
const [cli, ...cliArgs] = resolveCliArgsFromVSCodeExecutablePath(exe);
const q = (s) => `"${s}"`;
const install = spawnSync(
  [
    q(cli),
    ...cliArgs.map(q),
    "--install-extension",
    q(vsix),
    "--extensions-dir",
    q(extensionsDir),
    "--user-data-dir",
    q(userDataDir),
  ].join(" "),
  { stdio: "inherit", shell: true },
);
if (install.status !== 0) {
  console.error(`code --install-extension exited ${install.status}`);
  process.exit(1);
}
const listed = spawnSync(
  [
    q(cli),
    ...cliArgs.map(q),
    "--list-extensions",
    "--extensions-dir",
    q(extensionsDir),
    "--user-data-dir",
    q(userDataDir),
  ].join(" "),
  { encoding: "utf8", shell: true },
);
console.log(listed.stdout);
if (!/^johnml1135\.vern$/m.test(listed.stdout)) {
  console.error("johnml1135.vern is not listed after install");
  process.exit(1);
}

// Starts the installed extension: the stub is only the host's development folder; the extension under test
// is the vsix copy in extensionsDir.
try {
  await runTests({
    vscodeExecutablePath: exe,
    extensionDevelopmentPath: join(root, "scripts", "windows-install-smoke", "stub"),
    extensionTestsPath: join(root, "scripts", "windows-install-smoke", "suite.cjs"),
    launchArgs: [
      "--extensions-dir",
      extensionsDir,
      "--user-data-dir",
      userDataDir,
      "--disable-workspace-trust",
    ],
    extensionTestsEnv: { VERN_SMOKE_PIN_TAG: pin.tag, VERN_SMOKE_BIN: asset.name },
  });
} catch (e) {
  console.error(`smoke test failed: ${e}`);
  process.exit(1);
}

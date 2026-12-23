// Install test for a built vsix on plain VS Code (issue #17): downloads VS Code with @vscode/test-electron,
// installs the vsix with `code --install-extension` into an isolated extensions dir, checks that FieldWorks Markdown
// came with it (from the Marketplace, so this needs the network), removes FieldWorks Markdown, starts VS Code on that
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
const code = (args, options) =>
  spawnSync(
    [
      q(cli),
      ...cliArgs.map(q),
      ...args,
      "--extensions-dir",
      q(extensionsDir),
      "--user-data-dir",
      q(userDataDir),
    ].join(" "),
    { shell: true, ...options },
  );
const run = (args) => {
  const r = code(args, { stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`code ${args.join(" ")} exited ${r.status}`);
    process.exit(1);
  }
};
const installedIds = () => {
  const { stdout } = code(["--list-extensions"], { encoding: "utf8" });
  console.log(stdout);
  return stdout.split(/\r?\n/);
};
const expect = (ok, message) => {
  if (!ok) {
    console.error(message);
    process.exit(1);
  }
};

// The install a person gets (#573): the extension pack fetches FieldWorks Markdown from the Marketplace. VS Code only
// warns when it cannot, for a vsix, so the list is what shows it. It is then removed, and the smoke test below runs
// Vern without it.
run(["--install-extension", q(vsix)]);
const after = installedIds();
expect(after.includes("johnml1135.vern"), "johnml1135.vern is not listed after install");
expect(after.includes("johnml1135.fwmd"), "installing vern did not install johnml1135.fwmd");
run(["--uninstall-extension", "johnml1135.fwmd"]);
const left = installedIds();
expect(left.includes("johnml1135.vern"), "removing johnml1135.fwmd removed vern");
expect(!left.includes("johnml1135.fwmd"), "johnml1135.fwmd is still listed after uninstall");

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

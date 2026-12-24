// Runs inside the VS Code host started by scripts/windows-install-smoke.mjs, with the built vsix installed
// from an isolated extensions dir (not the repo's dist). Reads its inputs from the environment:
//   VERN_SMOKE_PIN_TAG  the tag in pangloss.pin.json, e.g. v0.51.0
//   VERN_SMOKE_BIN      the bundled binary file name for this platform, e.g. pangloss-win-x64.exe
const assert = require("node:assert");
const { spawnSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const { join } = require("node:path");
const vscode = require("vscode");

exports.run = async function run() {
  const tag = process.env.VERN_SMOKE_PIN_TAG;
  const binName = process.env.VERN_SMOKE_BIN;
  assert.ok(tag && binName, "VERN_SMOKE_PIN_TAG and VERN_SMOKE_BIN must be set");

  const ext = vscode.extensions.getExtension("johnml1135.vern");
  assert.ok(ext, "johnml1135.vern is installed in the isolated extensions dir");
  assert.ok(
    !ext.extensionPath.includes("packages"),
    `the installed copy is under test, not the repo: ${ext.extensionPath}`,
  );
  assert.strictEqual(vscode.extensions.getExtension("johnml1135.fwmd"), undefined);
  await ext.activate();
  assert.ok(ext.isActive, "the extension activated");

  const declared = (ext.packageJSON.contributes?.commands ?? []).map((c) => c.command);
  assert.ok(declared.length > 0, "the vsix declares commands");
  const registered = new Set(await vscode.commands.getCommands(true));
  const missing = declared.filter((c) => !registered.has(c));
  assert.deepStrictEqual(missing, [], `declared commands not registered: ${missing.join(", ")}`);

  const bin = join(ext.extensionPath, "dist", "bin", binName);
  assert.ok(existsSync(bin), `the bundled binary is inside the installed extension: ${bin}`);
  const r = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 30_000 });
  assert.strictEqual(
    r.status,
    0,
    `${bin} --version exited ${r.status}: ${r.stderr}${r.error ?? ""}`,
  );
  assert.strictEqual(
    r.stdout.split(/\r?\n/, 1)[0].trim(),
    `pangloss ${tag.replace(/^v/, "")}`,
    "the binary version matches the pin",
  );
  const d = spawnSync(bin, ["--describe"], {
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 64 << 20,
  });
  assert.strictEqual(d.status, 0, `--describe exited ${d.status}: ${d.stderr}`);
  assert.strictEqual(JSON.parse(d.stdout).schema, "pangloss.describe");
  console.log(`smoke ok: ${declared.length} commands registered, ${bin} ${r.stdout.trim()}`);
};

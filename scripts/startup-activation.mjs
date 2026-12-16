// The real-window test of #482: Vern starts with VS Code and does nothing until a project is chosen.
//   xvfb-run -a node scripts/startup-activation.mjs      (never on a real desktop; needs a built extension,
//   the pinned PanGloss at packages/vscode/dist/bin or $PANGLOSS_BIN, and the public tam sample)
// Windows, each a fresh launch with nothing touched (no sidebar, no command):
//   baseline  a do-nothing extension, for the cost of the window itself
//   noproject Vern, a folder, no project: active, nothing started, no PanGloss, no squiggle, no status text
//   project   Vern, the same folder with the sample chosen: a squiggle on the planted misspelling, no click
// Why not a test-cli test: a window restores the saved project while the extension activates, before test code
// runs, so a test cannot be the one that chose it. A first window (mode "prep") chooses the project and stays 3 s;
// the "project" window reuses its user-data dir. Prints the start-up numbers; exits 1 on a failed assertion.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runTests } from "@vscode/test-electron";
import { ensureTamSample } from "../packages/vscode/test/fixtures/tam-sample.ts";

if (!process.env.DISPLAY) {
  console.error("DISPLAY is not set: run this under xvfb-run (never on a real desktop).");
  process.exit(2);
}
const root = resolve(import.meta.dirname, "..");
const ext = join(root, "packages/vscode");
const key = `${process.platform}-${process.arch}`;
const binary = process.env.PANGLOSS_BIN ?? join(ext, "dist/bin", `pangloss-${key}`);
for (const need of [join(ext, "dist/extension.cjs"), binary])
  if (!existsSync(need)) {
    console.error(`missing ${need}: run npm run build and node scripts/fetch-pangloss.mjs ${key}`);
    process.exit(2);
  }

const work = mkdtempSync(join(tmpdir(), "vern-startup-"));
const sample = await ensureTamSample(join(work, "sample"));
const folder = join(work, "ws");
mkdirSync(folder);
// A valid form and the planted misspelling of the integration fixture.
const file = join(folder, "sample.txt");
writeFileSync(file, "சென்றான் தட்டச செல்வான்\n");
const userRoot = mkdtempSync(join(work, "userroot-"));
const reps = Number(process.env.VERN_STARTUP_REPS ?? 3);

async function launch(name, { extensionPath, userData, ...scenario }) {
  const out = join(work, `${name}.json`);
  await runTests({
    extensionDevelopmentPath: extensionPath,
    extensionTestsPath: join(ext, "test/startup/probe.cjs"),
    extensionTestsEnv: {
      VERN_STARTUP_CASE: JSON.stringify({ name, out, binary, ...scenario }),
      VERN_USER_CONFIG_ROOT: userRoot,
    },
    launchArgs: [
      folder,
      "--user-data-dir",
      userData,
      "--extensions-dir",
      mkdtempSync(join(work, "exts-")),
      "--disable-extensions",
      "--disable-gpu",
      "--no-sandbox",
      "--disable-workspace-trust",
      "--skip-welcome",
      "--skip-release-notes",
    ],
  });
  return JSON.parse(readFileSync(out, "utf8"));
}

// `--disable-extensions` keeps the user's own out; the development extension is still loaded.
const prepData = mkdtempSync(join(work, "ud-prep-"));
const prep = await launch("prep", {
  extensionPath: ext,
  userData: prepData,
  mode: "prep",
  project: sample.project,
});
if (prep.project !== sample.project)
  throw new Error(`prep did not choose the project: ${JSON.stringify(prep)}`);

const fresh = (withProject) => {
  const d = mkdtempSync(join(work, "ud-"));
  if (withProject) cpSync(prepData, d, { recursive: true });
  else {
    // The binary path is a user setting, so the no-project window has it too: only the project is missing.
    mkdirSync(join(d, "User"), { recursive: true });
    cpSync(join(prepData, "User", "settings.json"), join(d, "User", "settings.json"));
  }
  return d;
};
const noopPath = join(ext, "test/startup/noop");
const rows = { baseline: [], noproject: [], project: [] };
for (let i = 1; i <= reps; i++) {
  rows.baseline.push(
    await launch(`baseline-${i}`, {
      extensionPath: noopPath,
      userData: fresh(false),
      mode: "measure",
      idleMs: 6000,
    }),
  );
  rows.noproject.push(
    await launch(`noproject-${i}`, {
      extensionPath: ext,
      userData: fresh(false),
      mode: "measure",
      idleMs: 6000,
      file,
      waitMs: 4000,
    }),
  );
  rows.project.push(
    await launch(`project-${i}`, {
      extensionPath: ext,
      userData: fresh(true),
      mode: "measure",
      idleMs: 6000,
      file,
      waitMs: 30000,
    }),
  );
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const failures = [];
const check = (ok, msg) => ok || failures.push(msg);
for (const r of rows.noproject) {
  check(r.notes.length === 0, `${r.name}: ${r.notes.join(" ")}`);
  check(r.active === true, `${r.name}: Vern is not active after start-up`);
  check(r.scoped === false, `${r.name}: project-scoped parts are running with no project`);
  check(r.statusText === "", `${r.name}: a status item exists: ${r.statusText}`);
  check(
    r.panglossAtIdle === 0 && r.panglossAfterOpen === 0,
    `${r.name}: a PanGloss process exists`,
  );
  check(r.squiggleMs === null, `${r.name}: a squiggle with no project`);
}
for (const r of rows.project) {
  check(r.notes.length === 0, `${r.name}: ${r.notes.join(" ")}`);
  check(r.active === true, `${r.name}: Vern is not active with no sidebar opened`);
  check(r.scoped === true, `${r.name}: project-scoped parts are not running`);
  check(r.squiggleMs !== null, `${r.name}: no squiggle on the misspelling (no sidebar opened)`);
}
const num = (rs, k) => median(rs.map((r) => r[k]).filter((v) => typeof v === "number"));
console.log(
  [
    `start-up with no project (median of ${reps} windows, this runner):`,
    `  active after ${num(rows.noproject, "activeAtMs")} ms; host RSS ${num(rows.noproject, "rssMB")} MB vs ${num(rows.baseline, "rssMB")} MB with a do-nothing extension (heap ${num(rows.noproject, "heapMB")} vs ${num(rows.baseline, "heapMB")} MB)`,
    `with the project chosen: active after ${num(rows.project, "activeAtMs")} ms, squiggle ${num(rows.project, "squiggleMs")} ms after opening the file, host RSS ${num(rows.project, "rssMB")} MB`,
  ].join("\n"),
);
writeFileSync(join(process.cwd(), "startup-activation.json"), JSON.stringify(rows, null, 1));
if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}

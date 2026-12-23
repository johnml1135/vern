// The real-window test of #482: Vern starts with VS Code and does nothing until a project is chosen.
//   xvfb-run -a node scripts/startup-activation.mjs      (never on a real desktop; needs out/vern-<target>.vsix from
//   `npm run package`, the pinned PanGloss at packages/vscode/dist/bin or $PANGLOSS_BIN, and the public tam sample)
// Windows, each a fresh launch with nothing touched (no sidebar, no command):
//   baseline  no Vern installed, for the cost of the window itself
//   noproject Vern, a folder, no project: active, project-scoped set not started, no PanGloss, no squiggle, no status text
//   project   Vern, the same folder with the sample chosen: a squiggle on the planted misspelling, no click, with a
//             bogus `vern.pangloss.path` in the workspace settings that must be ignored
// Not tested (a probe cannot see another extension's watchers or messages): file watchers and messages.
// Why not a test-cli test: a test window (runTests) keeps its storage in memory, so a saved project can be neither
// kept nor started with, and the extension restores it while it activates, before any test code runs. Here each
// window is a plain launch of the packaged vsix with a small probe extension that observes and quits the window the
// normal way, which writes its storage. A first window (mode "prep") chooses the project; the "project" window reuses
// its user-data dir. Prints the start-up numbers; exits 1 on a failed assertion.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resolveCliArgsFromVSCodeExecutablePath } from "@vscode/test-electron";
import { ensureTamSample } from "../packages/vscode/test/fixtures/tam-sample.ts";
import { ensureVSCode } from "./vscode-cache.mjs";

if (!process.env.DISPLAY) {
  console.error("DISPLAY is not set: run this under xvfb-run (never on a real desktop).");
  process.exit(2);
}
const root = resolve(import.meta.dirname, "..");
const ext = join(root, "packages/vscode");
const key = `${process.platform}-${process.arch}`;
const binary = process.env.PANGLOSS_BIN ?? join(ext, "dist/bin", `pangloss-${key}`);
const vsix = join(root, "out", `vern-${key}.vsix`);
for (const need of [vsix, binary])
  if (!existsSync(need)) {
    console.error(
      `missing ${need}: run npm run package -- ${key} 0.0.0 after fetch-pangloss.mjs ${key}`,
    );
    process.exit(2);
  }

const work = mkdtempSync(join(tmpdir(), "vern-startup-"));
const sample = await ensureTamSample(join(work, "sample"));
const folder = join(work, "ws");
mkdirSync(folder);
// A valid form and the planted misspelling of the integration fixture.
const file = join(folder, "sample.txt");
writeFileSync(file, "சென்றான் தட்டச செல்வான்\n");
// A workspace file naming a program that does not exist: `vern.pangloss.path` has machine scope, so it must be
// ignored. If Vern honoured it, the "project" window below would have no squiggle.
mkdirSync(join(folder, ".vscode"));
writeFileSync(
  join(folder, ".vscode", "settings.json"),
  JSON.stringify({ "vern.pangloss.path": join(work, "no-such-pangloss") }),
);
const userRoot = mkdtempSync(join(work, "userroot-"));
const reps = Number(process.env.VERN_STARTUP_REPS ?? 3);

const executable = await ensureVSCode(process.env.VSCODE_VERSION ?? "stable");
const [cli, ...cliArgs] = resolveCliArgsFromVSCodeExecutablePath(executable);
const withVern = mkdtempSync(join(work, "exts-vern-"));
const without = mkdtempSync(join(work, "exts-none-"));
const installed = spawnSync(
  cli,
  [
    ...cliArgs,
    "--extensions-dir",
    withVern,
    "--user-data-dir",
    mkdtempSync(join(work, "ud-i-")),
    "--install-extension",
    vsix,
    // Vern alone, offline: FieldWorks Markdown, the other member of its extension pack, is not fetched, so these
    // windows also show that Vern works without it (#573). The release's Windows install test fetches it.
    "--do-not-include-pack-dependencies",
  ],
  { encoding: "utf8" },
);
if (installed.status !== 0)
  throw new Error(`install failed: ${installed.stderr || installed.stdout}`);

async function launch(name, { vern, userData, folder: openFolder = folder, ...scenario }) {
  const out = join(work, `${name}.json`);
  await new Promise((done) => {
    const child = spawn(
      executable,
      [
        openFolder,
        `--extensionDevelopmentPath=${join(ext, "test/startup/probe")}`,
        "--extensions-dir",
        vern ? withVern : without,
        "--user-data-dir",
        userData,
        "--disable-gpu",
        "--no-sandbox",
        "--disable-workspace-trust",
        "--skip-welcome",
        "--skip-release-notes",
        "--disable-telemetry",
      ],
      {
        stdio: "ignore",
        env: {
          ...process.env,
          VERN_STARTUP_CASE: JSON.stringify({ name, out, binary, ...scenario }),
          VERN_USER_CONFIG_ROOT: userRoot,
        },
      },
    );
    const timer = setTimeout(() => child.kill("SIGKILL"), 150_000);
    child.on("exit", () => {
      clearTimeout(timer);
      done();
    });
  });
  if (!existsSync(out)) throw new Error(`${name}: the window wrote no result`);
  return JSON.parse(readFileSync(out, "utf8"));
}

const prepData = mkdtempSync(join(work, "ud-prep-"));
const prep = await launch("prep", {
  vern: true,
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
const rows = { baseline: [], noproject: [], project: [] };
for (let i = 1; i <= reps; i++) {
  rows.baseline.push(
    await launch(`baseline-${i}`, {
      vern: false,
      userData: fresh(false),
      mode: "measure",
      idleMs: 6000,
    }),
  );
  rows.noproject.push(
    await launch(`noproject-${i}`, {
      vern: true,
      userData: fresh(false),
      mode: "measure",
      idleMs: 6000,
      file,
      waitMs: 4000,
    }),
  );
  rows.project.push(
    await launch(`project-${i}`, {
      vern: true,
      userData: fresh(true),
      mode: "measure",
      idleMs: 6000,
      file,
      waitMs: 30000,
    }),
  );
}

// Close project (#494). `closed-saved`: the saved choice. `closed-listed`: the same plus the project listed in the
// workspace's own settings file (shared by a team), which must not be edited and must not bring the project back.
// Each closes twice at once, looks, chooses the project again, closes again, then a fresh window of the same user-data
// dir (a reload) must start with nothing.
const settingsText = (dir) => readFileSync(join(dir, ".vscode", "settings.json"), "utf8");
const listedFolder = join(work, "ws-listed");
mkdirSync(join(listedFolder, ".vscode"), { recursive: true });
writeFileSync(join(listedFolder, "sample.txt"), readFileSync(file));
writeFileSync(
  join(listedFolder, ".vscode", "settings.json"),
  JSON.stringify({ "vern.grammarProjects": [sample.project] }, null, 2),
);
const settingsBefore = settingsText(listedFolder);
const listedData = mkdtempSync(join(work, "ud-listed-"));
cpSync(prepData, listedData, { recursive: true });
const listedPrep = await launch("prep-listed", {
  vern: true,
  userData: listedData,
  folder: listedFolder,
  mode: "prep",
  project: sample.project,
});
if (listedPrep.project !== sample.project)
  throw new Error(`prep-listed did not choose the project: ${JSON.stringify(listedPrep)}`);
const closeCases = {
  "closed-saved": { dir: fresh(true), folder, file },
  "closed-listed": {
    dir: listedData,
    folder: listedFolder,
    file: join(listedFolder, "sample.txt"),
  },
};
const closed = {};
for (const [name, c] of Object.entries(closeCases)) {
  const closing = await launch(`${name}-close`, {
    vern: true,
    userData: c.dir,
    folder: c.folder,
    mode: "measure",
    idleMs: 3000,
    file: c.file,
    waitMs: 30000,
    close: true,
    project: sample.project,
  });
  const reloaded = await launch(`${name}-reload`, {
    vern: true,
    userData: c.dir,
    folder: c.folder,
    mode: "measure",
    idleMs: 6000,
    file: c.file,
    waitMs: 6000,
  });
  closed[name] = { closing, reloaded };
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
  check(
    r.squiggleMs !== null,
    `${r.name}: no squiggle on the misspelling (no sidebar opened; or a workspace vern.pangloss.path was used)`,
  );
}
const gone = (name, r) => {
  check(r.diagnostics === 0, `${name}: ${r.diagnostics} squiggles are left`);
  check(r.pangloss === 0, `${name}: ${r.pangloss} PanGloss processes are left`);
  check(r.statusText === "", `${name}: status text is left: ${r.statusText}`);
  check(
    r.languageText === "" || r.languageText === undefined,
    `${name}: language text is left: ${r.languageText}`,
  );
  check(r.scoped === false, `${name}: project-scoped parts are still running`);
  check(!r.vernHovers, `${name}: a Vern hover is still answered`);
  check(r.project === null, `${name}: a project is still chosen`);
};
for (const [name, { closing, reloaded }] of Object.entries(closed)) {
  check(closing.notes.length === 0, `${name}: ${closing.notes.join(" ")}`);
  check(closing.before.diagnostics > 0, `${name}: no squiggle before the close`);
  check(
    closing.before.vernHovers > 0,
    `${name}: no Vern hover before the close, so the check after it proves nothing (${closing.before.hoverRaw})`,
  );
  check(closing.before.pangloss > 0, `${name}: no PanGloss process before the close`);
  check(
    JSON.stringify([...closing.closeResults].sort()) === "[false,true]",
    `${name}: a double click should close once: ${JSON.stringify(closing.closeResults)}`,
  );
  gone(`${name} after close`, closing.afterClose);
  check(closing.reopened?.diagnostics > 0, `${name}: choosing the project again gave no squiggle`);
  check(closing.closeAgain === true, `${name}: the second close did not close`);
  gone(`${name} after second close`, closing.afterSecondClose);
  check(reloaded.active === true, `${name}: Vern is not active after the reload`);
  check(reloaded.notes.length === 0, `${name} reload: ${reloaded.notes.join(" ")}`);
  gone(`${name} after reload`, {
    diagnostics: reloaded.squiggleMs === null ? 0 : 1,
    pangloss: Math.max(reloaded.panglossAtIdle ?? 0, reloaded.panglossAfterOpen ?? 0),
    statusText: reloaded.statusText,
    languageText: "",
    scoped: reloaded.scoped,
    project: reloaded.project ?? null,
  });
}
check(settingsText(listedFolder) === settingsBefore, "the workspace settings file was edited");
const num = (rs, k) => median(rs.map((r) => r[k]).filter((v) => typeof v === "number"));
console.log(
  [
    `start-up with no project (median of ${reps} windows, this runner):`,
    `  active after ${num(rows.noproject, "activeAtMs")} ms; host RSS ${num(rows.noproject, "rssMB")} MB vs ${num(rows.baseline, "rssMB")} MB with a do-nothing extension (heap ${num(rows.noproject, "heapMB")} vs ${num(rows.baseline, "heapMB")} MB)`,
    `with the project chosen: active after ${num(rows.project, "activeAtMs")} ms, squiggle ${num(rows.project, "squiggleMs")} ms after opening the file, host RSS ${num(rows.project, "rssMB")} MB`,
  ].join("\n"),
);
writeFileSync(
  join(process.cwd(), "startup-activation.json"),
  JSON.stringify({ ...rows, closed }, null, 1),
);
if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}

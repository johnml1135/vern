// Runs inside a VS Code window (extensionTestsPath) for scripts/startup-activation.mjs (#482). Plain CommonJS so no
// build step sits between the test and the extension. It only observes; mode "prep" chooses the project.
const vscode = require("vscode");
const fs = require("node:fs");
const cp = require("node:child_process");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SC = JSON.parse(process.env.VERN_STARTUP_CASE);

function panglossProcesses() {
  try {
    return cp
      .execSync("ps -eo pid,args", { encoding: "utf8" })
      .split("\n")
      .filter((l) => /pangloss/.test(l) && !/ps -eo/.test(l)).length;
  } catch {
    return -1;
  }
}

exports.run = async () => {
  const t0 = Date.now();
  const R = { name: SC.name, notes: [] };
  const ext = () => vscode.extensions.getExtension("johnml1135.vern");
  let activeAt = null;
  const poll = setInterval(() => {
    if (activeAt === null && ext()?.isActive) activeAt = Date.now() - t0;
  }, 20);
  try {
    if (SC.mode === "prep") {
      // A test window cannot start with a saved project: the workspace state is written by a window, and the
      // extension restores it while it activates, before any test code runs. So this window chooses the project
      // and stays long enough for the state to reach the user-data dir; the next window reuses that dir.
      const api = await ext().activate();
      await vscode.workspace
        .getConfiguration("vern")
        .update("pangloss.path", SC.binary, vscode.ConfigurationTarget.Global);
      await api.settingsHandled();
      await vscode.commands.executeCommand("vern.pickProject", { path: SC.project });
      await sleep(3000);
      R.project = api.getProject();
    } else {
      // Touch nothing: no sidebar, no command. Wait for the window to settle, then look.
      await sleep(SC.idleMs);
      R.activeAtMs = activeAt;
      R.rssMB = Math.round(process.memoryUsage().rss / 1048576);
      R.heapMB = Math.round(process.memoryUsage().heapUsed / 1048576);
      const e = ext();
      R.active = Boolean(e?.isActive);
      if (e?.isActive) {
        const api = e.exports;
        if (!api) R.notes.push("active but no exports");
        R.scoped = api?.projectScopedRunning();
        R.statusText = api?.statusText();
        R.project = api?.getProject() ?? null;
      }
      R.panglossAtIdle = panglossProcesses();
      if (SC.file) {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(SC.file));
        await vscode.window.showTextDocument(doc);
        const t = Date.now();
        let first = null;
        while (Date.now() - t < SC.waitMs) {
          if (first === null && vscode.languages.getDiagnostics(doc.uri).length > 0)
            first = Date.now() - t;
          if (first !== null) break;
          await sleep(50);
        }
        R.squiggleMs = first;
        R.diagnostics = vscode.languages.getDiagnostics(doc.uri).map((d) => d.message);
        R.panglossAfterOpen = panglossProcesses();
        R.scopedAfterOpen = ext()?.exports?.projectScopedRunning() ?? null;
      }
    }
  } catch (err) {
    R.notes.push(String(err?.stack ?? err));
  }
  clearInterval(poll);
  fs.writeFileSync(SC.out, JSON.stringify(R, null, 1));
};

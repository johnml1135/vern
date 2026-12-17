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
        if (SC.close) {
          // Close #494: closed twice at once (a double click), then everything must be gone.
          const api = ext().exports;
          const diagnostics = () => vscode.languages.getDiagnostics(doc.uri).length;
          const look = async () => {
            await sleep(1500);
            return {
              diagnostics: diagnostics(),
              pangloss: panglossProcesses(),
              statusText: api.statusText(),
              languageText: api.languageStatusText(),
              scoped: api.projectScopedRunning(),
              project: api.getProject() ?? null,
              // Any hover that mentions Vern (its hover carries `command:vern.` links).
              vernHovers: (
                (await vscode.commands.executeCommand(
                  "vscode.executeHoverProvider",
                  doc.uri,
                  new vscode.Position(0, 2),
                )) ?? []
              ).filter((h) => h.contents.some((c) => /vern/i.test(String(c.value ?? c)))).length,
            };
          };
          R.before = { diagnostics: diagnostics(), pangloss: panglossProcesses() };
          // The hover before the close must exist, or the check after it proves nothing: asked again for a while, since the
          // first answer waits for the engine.
          const hoverCount = async () =>
            (
              (await vscode.commands.executeCommand(
                "vscode.executeHoverProvider",
                doc.uri,
                new vscode.Position(0, 2),
              )) ?? []
            ).filter((h) => h.contents.some((c) => /vern/i.test(String(c.value ?? c)))).length;
          const tHover = Date.now();
          R.before.vernHovers = await hoverCount();
          while (R.before.vernHovers === 0 && Date.now() - tHover < 20000) {
            await sleep(500);
            R.before.vernHovers = await hoverCount();
          }
          R.before.hoverRaw = JSON.stringify(
            (await vscode.commands.executeCommand(
              "vscode.executeHoverProvider",
              doc.uri,
              new vscode.Position(0, 2),
            )) ?? [],
          ).slice(0, 300);
          R.closeResults = await Promise.all([
            vscode.commands.executeCommand("vern.closeProject"),
            vscode.commands.executeCommand("vern.closeProject"),
          ]);
          R.afterClose = await look();
          if (SC.project) {
            // Choosing the same project again works at once, and closing again works too.
            await vscode.commands.executeCommand("vern.pickProject", { path: SC.project });
            const t2 = Date.now();
            while (diagnostics() === 0 && Date.now() - t2 < SC.waitMs) await sleep(50);
            R.reopened = { diagnostics: diagnostics(), scoped: api.projectScopedRunning() };
            R.closeAgain = await vscode.commands.executeCommand("vern.closeProject");
            R.afterSecondClose = await look();
          }
        }
      }
    }
  } catch (err) {
    R.notes.push(String(err?.stack ?? err));
  }
  clearInterval(poll);
  fs.writeFileSync(SC.out, JSON.stringify(R, null, 1));
};

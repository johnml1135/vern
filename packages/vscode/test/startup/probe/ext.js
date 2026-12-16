const vscode = require("vscode");
const { run } = require("./run.js");

// Observe, then quit the window the normal way so its storage is written: a window run for tests (runTests,
// extensionTestsPath) keeps its storage in memory, so it can neither keep a chosen project for the next window
// nor be started with one.
exports.activate = () => {
  run()
    .catch(() => {})
    .finally(() => setTimeout(() => vscode.commands.executeCommand("workbench.action.quit"), 500));
};

// A custom text editor with the live Guide editor's viewType and nothing else: a webview that says so. Loaded next to vern
// by .vscode-test.mjs so the suite can show a document without a text editor (test/suite/shown.test.ts).
const vscode = require("vscode");

exports.activate = (context) => {
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider("vern.fwmdLive", {
      resolveCustomTextEditor(_document, panel) {
        panel.webview.html = "<!doctype html><html><body>stand-in live Guide editor</body></html>";
      },
    }),
  );
};

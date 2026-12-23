import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { PANGLOSS_DIR } from "@vern/engine";
import * as vscode from "vscode";
import { samePath } from "./spell-ignore.ts";

/**
 * Watches the files of one kind (`glob`, one `*`) in the `.pangloss` folder of the first folder, and that folder too:
 * VS Code can report nothing for a file that arrives with a new folder (a first pull), only the folder when the folder
 * goes, and only a change of the folder when another is put in its place (#682, #689). A file event is passed on as it
 * comes. A folder event passes on the files whose text is not what was last passed on, so a write inside the folder
 * that leaves these files alone does nothing.
 */
export function watchPangloss(
  root: () => string | undefined,
  glob: string,
  changed: (uri: vscode.Uri) => void,
): vscode.Disposable {
  const name = new RegExp(`^${glob.replaceAll(".", "\\.").replace("*", ".+")}$`);
  const known = new Map<string, { path: string; text: string | undefined }>();
  const read = (path: string): string | undefined => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  };
  /** The folder of the first folder, when `dir` is it. */
  const own = (dir: string): string | undefined => {
    const first = root();
    if (!first || basename(dir) !== PANGLOSS_DIR) return undefined;
    return samePath(dirname(dir)) === samePath(first) ? dir : undefined;
  };
  const listed = (dir: string): string[] => {
    try {
      return readdirSync(dir).flatMap((f) => (name.test(f) ? [join(dir, f)] : []));
    } catch {
      return [];
    }
  };
  const first = root();
  for (const path of first ? listed(join(first, PANGLOSS_DIR)) : [])
    known.set(samePath(path), { path, text: read(path) });

  const file = (uri: vscode.Uri): void => {
    if (!name.test(basename(uri.fsPath)) || !own(dirname(uri.fsPath))) return;
    known.set(samePath(uri.fsPath), { path: uri.fsPath, text: read(uri.fsPath) });
    changed(uri);
  };
  const folder = (uri: vscode.Uri): void => {
    const dir = own(uri.fsPath);
    if (!dir) return;
    const paths = new Map([...known].map(([key, f]) => [key, f.path]));
    for (const path of listed(dir)) paths.set(samePath(path), path);
    for (const [key, path] of paths) {
      const text = read(path);
      if (text === known.get(key)?.text) continue;
      known.set(key, { path, text });
      changed(vscode.Uri.file(path));
    }
  };

  const parts = [
    { watcher: vscode.workspace.createFileSystemWatcher(`**/${PANGLOSS_DIR}/${glob}`), on: file },
    { watcher: vscode.workspace.createFileSystemWatcher(`**/${PANGLOSS_DIR}`), on: folder },
  ].flatMap(({ watcher, on }) => [
    watcher,
    watcher.onDidChange(on),
    watcher.onDidCreate(on),
    watcher.onDidDelete(on),
  ]);
  return { dispose: () => parts.forEach((p) => void p.dispose()) };
}

import { isSearchable, PANGLOSS_DIR } from "@vern/engine";

/** Folders a search never reads: dependencies, VCS data, build output, the editor's settings and Vern's own files. */
export const EXCLUDED_DIRS = [
  "node_modules",
  ".git",
  "dist",
  "out",
  ".vscode-test",
  ".vscode",
  PANGLOSS_DIR,
];

/** A file Vern or PanGloss keeps (roots, word lists, config): not the user's text, so never read or checked (vern#565). */
export const isVernData = (path: string): boolean => path.split(/[\\/]/).includes(PANGLOSS_DIR);

/** The same exclusion for a path (an open document the glob did not filter). */
export const isExcluded = (path: string): boolean =>
  path.split(/[\\/]/).some((seg) => EXCLUDED_DIRS.includes(seg));

/**
 * Would a search read this workspace-relative path: a searchable extension (any, for a folder) and nothing under
 * an excluded folder. A new file that fails this changes no scan.
 */
export const isScannedPath = (relative: string, directory = false): boolean =>
  !isExcluded(relative) && (directory || isSearchable(relative));

import { isSearchable } from "@vern/engine";

/** Folders a search never reads: dependencies, VCS data and build output. */
export const EXCLUDED_DIRS = ["node_modules", ".git", "dist", "out", ".vscode-test"];

/** The same exclusion for a path (an open document the glob did not filter). */
export const isExcluded = (path: string): boolean =>
  path.split(/[\\/]/).some((seg) => EXCLUDED_DIRS.includes(seg));

/**
 * Would a search read this workspace-relative path: a searchable extension (any, for a folder) and nothing under
 * an excluded folder. A new file that fails this changes no scan.
 */
export const isScannedPath = (relative: string, directory = false): boolean =>
  !isExcluded(relative) && (directory || isSearchable(relative));

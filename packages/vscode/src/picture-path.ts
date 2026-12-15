// Where a picture of a Guide may be read from (vscode-free). A picture is shown only when its real file (symlinks and
// `..` followed) lies inside the Guide's workspace folder, or inside the Guide's own folder when no workspace folder holds it.
import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export type PictureAnswer = { ok: true; file: string } | { ok: false; note: string };

export const OUTSIDE_NOTE = "Picture not shown: outside the workspace.";

const inside = (root: string, file: string): boolean => {
  const rel = relative(root, file);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
};

/**
 * `path` is as written in the Guide: relative to its folder, or with a leading `/` relative to a workspace folder.
 * `docDir` is the Guide's folder; `folders` are the workspace folders (the one holding the Guide bounds the picture).
 */
export async function resolvePicture(
  path: string,
  docDir: string,
  folders: readonly string[],
): Promise<PictureAnswer> {
  const real = async (p: string) => realpath(p).catch(() => undefined);
  const realDoc = await real(docDir);
  const realFolders = (await Promise.all(folders.map(real))).filter((f): f is string => !!f);
  const bound = realFolders.find((f) => realDoc !== undefined && inside(f, realDoc)) ?? realDoc;
  if (bound === undefined) return { ok: false, note: `Picture not found: ${path}` };
  const bare = path.replace(/^\/+/, "");
  const bases = [docDir, ...(path.startsWith("/") ? folders : [])];
  for (const base of bases) {
    const file = await real(resolve(join(base, bare)));
    if (file === undefined) continue;
    return inside(bound, file) ? { ok: true, file } : { ok: false, note: OUTSIDE_NOTE };
  }
  return { ok: false, note: `Picture not found: ${path}` };
}

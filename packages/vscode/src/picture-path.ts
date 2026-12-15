// Where a picture of a Guide may be read from (vscode-free). A picture is shown only when its real file (symlinks and
// `..` followed) lies inside the Guide's workspace folder, or inside the Guide's own folder when no workspace folder holds it.
import { realpath } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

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

/** The picture types the live editor draws and the picker offers. */
export const IMAGE_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "bmp",
  "avif",
] as const;

export type PictureRefAnswer =
  | { ok: true; path: string; alt: string }
  | { ok: false; note: string };

/**
 * The text a picked file is written as in the Guide: its path relative to the Guide's folder (always `/`), and the alt text
 * the box starts with (the file name without its extension). The file must be a picture type and, with its symlinks
 * followed, inside the same bound a drawn picture must be inside (`resolvePicture`): a picture the Guide could not
 * draw is not written into it. Nothing is copied or moved.
 */
export async function pictureRef(
  file: string,
  docDir: string,
  folders: readonly string[],
): Promise<PictureRefAnswer> {
  const ext = extname(file).slice(1).toLowerCase();
  if (!(IMAGE_EXTENSIONS as readonly string[]).includes(ext))
    return {
      ok: false,
      note: `Not a picture: ${basename(file)}. Pick a ${IMAGE_EXTENSIONS.join(", ")} file.`,
    };
  const path = relative(docDir, file).split(sep).join("/");
  if (/[<>\\\n\r]/.test(path))
    return {
      ok: false,
      note: `The file name has a character a Guide cannot hold in a picture path: ${basename(file)}. Rename it first.`,
    };
  const found = await resolvePicture(path, docDir, folders);
  if (!found.ok) return { ok: false, note: found.note };
  return { ok: true, path, alt: basename(file, extname(file)) };
}

/** `![alt](path)`: the alt text escaped so any text round-trips, the path in `<>` when it holds a space or a parenthesis. */
export function pictureMarkup(path: string, alt: string): string {
  const text = alt.replace(/\r?\n/g, " ").replace(/[\\[\]*_`]/g, (c) => `\\${c}`);
  const url = /[\s()]/.test(path) ? `<${path}>` : path;
  return `![${text}](${url})`;
}

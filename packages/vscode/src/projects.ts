import { readdir } from "node:fs/promises";
import { join } from "node:path";

export const WINDOWS_PROJECTS = "C:\\ProgramData\\SIL\\FieldWorks\\Projects";
export const WSL_PROJECTS = "/mnt/c/ProgramData/SIL/FieldWorks/Projects";

export function defaultProjectsFolder(
  platform: string,
  env: Record<string, string | undefined>,
): string {
  if (platform === "win32") return WINDOWS_PROJECTS;
  if (platform === "linux" && (env.WSL_DISTRO_NAME || env.WSL_INTEROP)) return WSL_PROJECTS;
  return "";
}

export interface ProjectEntry {
  name: string;
  path: string;
  /** A downloaded sample grammar, not one of the person's own FieldWorks projects. */
  sample?: boolean;
  /** Unpacked from a FieldWorks backup: the backup's file name (#307). A copy in Vern's own storage. */
  backup?: string;
}

/** Lists `*.fwdata` directly in the folder and one level down (`<name>/<name>.fwdata`). Read only. */
export async function listProjects(folder: string): Promise<ProjectEntry[]> {
  const found: ProjectEntry[] = [];
  let top: import("node:fs").Dirent[];
  try {
    top = await readdir(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const e of top) {
    if (e.isFile() && e.name.endsWith(".fwdata")) {
      found.push({ name: e.name.slice(0, -".fwdata".length), path: join(folder, e.name) });
    } else if (e.isDirectory()) {
      try {
        for (const f of await readdir(join(folder, e.name), { withFileTypes: true })) {
          if (f.isFile() && f.name.endsWith(".fwdata")) {
            found.push({
              name: f.name.slice(0, -".fwdata".length),
              path: join(folder, e.name, f.name),
            });
          }
        }
      } catch {
        // Unreadable project folder: skip it.
      }
    }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

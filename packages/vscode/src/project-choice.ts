import { stat } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { listProjects, type ProjectEntry } from "./projects.ts";

// "Vern: Pick FieldWorks Project" without a projects folder to look in (macOS and native Linux have no default),
// with nothing in it, or with projects somewhere else: browse for a `.fwdata` file and remember its folder.
// Pure of `vscode`: the host passes `ChoiceUi`.

export const CHOOSE = "Choose a .fwdata file…";
/** What `ChoiceUi.pick` answers when the person took the "Choose a .fwdata file…" row. */
export const BROWSE = "browse";

export interface ChoiceUi {
  /** A warning with buttons; the clicked button, or undefined when dismissed. */
  warn(message: string, ...buttons: string[]): Promise<string | undefined>;
  /** One project of the list, `BROWSE` for the extra "Choose a .fwdata file…" row, or undefined when dismissed. */
  pick(
    projects: readonly ProjectEntry[],
    current: string | undefined,
  ): Promise<ProjectEntry | typeof BROWSE | undefined>;
  /**
   * A file picker for one `.fwdata` file: a dialog that takes files and folders shows folders only on Linux and
   * Windows, so a file is all it asks for. The file's path, or undefined when cancelled.
   */
  browse(): Promise<string | undefined>;
}

export interface ChoiceInput {
  /** `vern.projectsFolder`, empty when unset. */
  configured: string;
  /** FieldWorks' own folder on Windows and WSL, empty elsewhere. */
  platformDefault: string;
  /** The folder a person chose last time (extension state, never a setting). */
  remembered: string | undefined;
  /** `project/` folders of downloaded sample grammars; listed after the person's own projects (#296). */
  samples: readonly string[];
  current: string | undefined;
  remember(folder: string): void | PromiseLike<void>;
  ui: ChoiceUi;
}

/** The `.fwdata` path to open, or undefined when nothing was chosen. Reads only. */
export async function chooseProject(input: ChoiceInput): Promise<string | undefined> {
  const folders = [...new Set([input.configured, input.platformDefault, input.remembered])].filter(
    (f): f is string => !!f?.trim(),
  );
  const samples: ProjectEntry[] = [];
  for (const dir of new Set(input.samples)) {
    for (const p of await listProjects(dir)) samples.push({ ...p, sample: true });
  }
  for (const folder of folders) {
    const projects = await listProjects(folder);
    if (projects.length > 0) {
      // A sample that a folder already lists (the person once chose it by hand) is one row, not two.
      const listed = new Set(projects.map((p) => resolve(p.path)));
      return chosen(input, [...projects, ...samples.filter((s) => !listed.has(resolve(s.path)))]);
    }
  }
  if (samples.length > 0) return chosen(input, samples);
  const message = folders[0]
    ? `Vern: no .fwdata projects under "${folders[0]}".`
    : "Vern: no FieldWorks projects folder is set.";
  if ((await input.ui.warn(message, CHOOSE)) !== CHOOSE) return undefined;
  return browse(input);
}

async function chosen(
  input: ChoiceInput,
  projects: readonly ProjectEntry[],
): Promise<string | undefined> {
  const picked = await input.ui.pick(projects, input.current);
  return picked === BROWSE ? browse(input) : picked?.path;
}

/**
 * The folder to remember for a chosen file: FieldWorks keeps `<Projects>/<name>/<name>.fwdata`, so there the
 * folder above the project's own, which lists its siblings next time; any other file remembers its own folder.
 */
export function folderToRemember(file: string): string {
  const own = dirname(file);
  const stem = basename(file, ".fwdata");
  return basename(own) === stem ? dirname(own) : own;
}

async function browse(input: ChoiceInput): Promise<string | undefined> {
  const chosen = await input.ui.browse();
  if (!chosen) return undefined;
  if (!chosen.endsWith(".fwdata")) {
    void input.ui.warn(`Vern: "${chosen}" is not a .fwdata file.`);
    return undefined;
  }
  try {
    if (!(await stat(chosen)).isFile()) throw new Error("not a file");
  } catch {
    void input.ui.warn(`Vern: cannot read "${chosen}".`);
    return undefined;
  }
  await input.remember(folderToRemember(chosen));
  return chosen;
}

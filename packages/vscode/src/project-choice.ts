import { stat } from "node:fs/promises";
import { dirname } from "node:path";
import { listProjects, type ProjectEntry } from "./projects.ts";

// "Vern: Pick FieldWorks Project" without a projects folder to look in (macOS and native Linux have no default)
// or with nothing in it: offer to browse for a `.fwdata` file or a folder, and remember where it was.
// Pure of `vscode`: the host passes `ChoiceUi`.

export const CHOOSE = "Choose a .fwdata file or folder…";

export interface ChoiceUi {
  /** A warning with buttons; the clicked button, or undefined when dismissed. */
  warn(message: string, ...buttons: string[]): Promise<string | undefined>;
  /** One project of the list (its `.fwdata` path), or undefined when dismissed. */
  pick(projects: readonly ProjectEntry[], current: string | undefined): Promise<string | undefined>;
  /** A file picker that takes a `.fwdata` file or a folder; its path, or undefined when cancelled. */
  browse(): Promise<string | undefined>;
}

export interface ChoiceInput {
  /** `vern.projectsFolder`, empty when unset. */
  configured: string;
  /** FieldWorks' own folder on Windows and WSL, empty elsewhere. */
  platformDefault: string;
  /** The folder a person chose last time (extension state, never a setting). */
  remembered: string | undefined;
  current: string | undefined;
  remember(folder: string): void | PromiseLike<void>;
  ui: ChoiceUi;
}

/** The `.fwdata` path to open, or undefined when nothing was chosen. Reads only. */
export async function chooseProject(input: ChoiceInput): Promise<string | undefined> {
  const folders = [...new Set([input.configured, input.platformDefault, input.remembered])].filter(
    (f): f is string => !!f?.trim(),
  );
  for (const folder of folders) {
    const projects = await listProjects(folder);
    if (projects.length > 0) return input.ui.pick(projects, input.current);
  }
  const message = folders[0]
    ? `Vern: no .fwdata projects under "${folders[0]}".`
    : "Vern: no FieldWorks projects folder is set.";
  if ((await input.ui.warn(message, CHOOSE)) !== CHOOSE) return undefined;
  const chosen = await input.ui.browse();
  if (!chosen) return undefined;
  return fromChoice(chosen, input);
}

async function fromChoice(chosen: string, input: ChoiceInput): Promise<string | undefined> {
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(chosen);
  } catch {
    void input.ui.warn(`Vern: cannot read "${chosen}".`);
    return undefined;
  }
  if (info.isFile()) {
    if (!chosen.endsWith(".fwdata")) {
      void input.ui.warn(`Vern: "${chosen}" is not a .fwdata file.`);
      return undefined;
    }
    await input.remember(dirname(chosen));
    return chosen;
  }
  const projects = await listProjects(chosen);
  if (projects.length === 0) {
    void input.ui.warn(`Vern: no .fwdata projects under "${chosen}".`);
    return undefined;
  }
  await input.remember(chosen);
  return projects.length === 1 ? projects[0]?.path : input.ui.pick(projects, input.current);
}

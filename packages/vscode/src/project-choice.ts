import { stat } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { type BackupResult, comparable, listBackupProjects } from "./backup.ts";
import { listProjects, type ProjectEntry } from "./projects.ts";

// "Vern: Pick FieldWorks Project" lists the projects it finds; two more rows reach the rest (#226, #307): browse
// for a `.fwdata` file or a project folder (remembered like a configured folder), or open a FieldWorks backup
// (`.fwbackup`), which Vern unpacks as a copy in its own storage (`backup.ts`).
// Pure of `vscode`: the host passes `ChoiceUi`.

export const BROWSE_LABEL = "Browse for a project…";
export const BACKUP_LABEL = "Open a FieldWorks backup…";
/** What `ChoiceUi.pick` answers when the person took the "Browse for a project…" row. */
export const BROWSE = "browse";
/** What `ChoiceUi.pick` answers when the person took the "Open a FieldWorks backup…" row. */
export const BACKUP = "backup";

export interface ChoiceUi {
  /** A warning with buttons; the clicked button, or undefined when dismissed. */
  warn(message: string, ...buttons: string[]): Promise<string | undefined>;
  /** One project of the list, `BROWSE` or `BACKUP` for the two extra rows, or undefined when dismissed. */
  pick(
    projects: readonly ProjectEntry[],
    current: string | undefined,
  ): Promise<ProjectEntry | typeof BROWSE | typeof BACKUP | undefined>;
  /**
   * A `.fwdata` file or a project folder (a dialog that takes both shows folders only on Linux and Windows, so
   * the host asks which). The path, or undefined when cancelled.
   */
  browse(): Promise<string | undefined>;
  /** A `.fwbackup` file. The path, or undefined when cancelled. */
  browseBackup(): Promise<string | undefined>;
}

/** "current", "sample grammar" and "from backup <file>", joined: a sample or a backup copy can also be the open project. */
function rowNotes(p: ProjectEntry, current: string | undefined): string {
  return [
    p.path === current ? "current" : "",
    p.sample ? "sample grammar" : "",
    p.backup ? `from backup ${p.backup}` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

export interface PickerRow {
  label: string;
  description?: string;
  detail?: string;
  /** The project this row opens, or the token of an extra row. */
  value: ProjectEntry | typeof BROWSE | typeof BACKUP;
}

/** The QuickPick rows: the projects, then the two extra rows (browse, backup). The host only draws them. */
export function pickerRows(
  projects: readonly ProjectEntry[],
  current: string | undefined,
): PickerRow[] {
  return [
    ...projects.map((p) => ({
      label: p.name,
      description: rowNotes(p, current) || undefined,
      detail: p.path,
      value: p,
    })),
    { label: BROWSE_LABEL, value: BROWSE },
    { label: BACKUP_LABEL, value: BACKUP },
  ];
}

/** The rows Pick adds after those while a project is chosen: each runs a command and picks nothing. */
export const chosenRows = (chosen: boolean): { label: string; command: string }[] =>
  chosen
    ? [
        { label: "Close the FieldWorks project", command: "vern.closeProject" },
        { label: "Add another project…", command: "vern.addProject" },
      ]
    : [];

export interface ChoiceInput {
  /** `vern.projectsFolder`, empty when unset. */
  configured: string;
  /** FieldWorks' own folder on Windows and WSL, empty elsewhere. */
  platformDefault: string;
  /** The folder a person chose last time (extension state, never a setting). */
  remembered: string | undefined;
  /** `project/` folders of downloaded sample grammars; listed after the person's own projects (#296). */
  samples: readonly string[];
  /** Vern's own folder of unpacked backups (`<storage>/backups`); its rows are marked "from backup" (#307). */
  backups: string;
  current: string | undefined;
  /** Project files left out of the list: the ones already open, when another is added (#607). */
  exclude?: readonly string[];
  /** Listed projects that did not open: each has a row, so it can be tried again. */
  unopened?: readonly string[];
  remember(folder: string): void | PromiseLike<void>;
  /** Unpacks a backup into `backups` (the host shows progress and a Cancel button). */
  openBackup(file: string): Promise<BackupResult>;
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
  const backups = await listBackupProjects(input.backups);
  const unopened = (input.unopened ?? []).map((path) => ({
    name: basename(path, ".fwdata"),
    path,
  }));
  // Samples, backup copies and unopened ones follow the person's own projects; one already listed by a folder is one row, not two.
  const extras = (listed: readonly ProjectEntry[]) => {
    const seen = new Set(listed.map((p) => resolve(p.path)));
    return [...samples, ...backups, ...unopened].filter((p) => {
      const key = resolve(p.path);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };
  for (const folder of folders) {
    const projects = await listProjects(folder);
    if (projects.length > 0) return chosen(input, [...projects, ...extras(projects)]);
  }
  if (samples.length + backups.length + unopened.length > 0) return chosen(input, extras([]));
  const message = folders[0]
    ? `Vern: no .fwdata projects under "${folders[0]}".`
    : "Vern: no FieldWorks projects folder is set.";
  const click = await input.ui.warn(message, BROWSE_LABEL, BACKUP_LABEL);
  if (click === BROWSE_LABEL) return browse(input);
  return click === BACKUP_LABEL ? backup(input) : undefined;
}

async function chosen(
  input: ChoiceInput,
  projects: readonly ProjectEntry[],
): Promise<string | undefined> {
  const out = new Set(await Promise.all((input.exclude ?? []).map((p) => comparable(p))));
  const keys = out.size ? await Promise.all(projects.map((p) => comparable(p.path))) : [];
  const picked = await input.ui.pick(
    projects.filter((_, i) => !out.has(keys[i] ?? "")),
    input.current,
  );
  if (picked === BROWSE) return browse(input);
  if (picked === BACKUP) return backup(input);
  return picked?.path;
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

/** A `.fwdata` file, or a folder that holds one project (several: the person picks). */
async function browse(input: ChoiceInput): Promise<string | undefined> {
  const chosen = await input.ui.browse();
  if (!chosen) return undefined;
  let isDir: boolean;
  try {
    isDir = (await stat(chosen)).isDirectory();
  } catch {
    void input.ui.warn(`Vern: cannot read "${chosen}".`);
    return undefined;
  }
  if (isDir) return fromFolder(input, chosen);
  if (!chosen.endsWith(".fwdata")) {
    void input.ui.warn(`Vern: "${chosen}" is not a .fwdata file or a project folder.`);
    return undefined;
  }
  await input.remember(folderToRemember(chosen));
  return chosen;
}

async function fromFolder(input: ChoiceInput, folder: string): Promise<string | undefined> {
  const projects = await listProjects(folder);
  if (projects.length === 0) {
    void input.ui.warn(`Vern: no .fwdata project in "${folder}".`);
    return undefined;
  }
  const only = projects.length === 1 ? projects[0] : undefined;
  if (only) {
    await input.remember(folderToRemember(only.path));
    return only.path;
  }
  const picked = await input.ui.pick(projects, input.current);
  if (!picked || picked === BROWSE || picked === BACKUP) return undefined;
  await input.remember(folder);
  return picked.path;
}

/** Unpacks a chosen `.fwbackup` (once; the same backup again is reused) and returns its project file. */
async function backup(input: ChoiceInput): Promise<string | undefined> {
  const file = await input.ui.browseBackup();
  return file ? openBackupFile(input, file) : undefined;
}

/** The unpack of one chosen backup file, without the dialog: its project file, or undefined after saying why. */
export async function openBackupFile(
  input: ChoiceInput,
  file: string,
): Promise<string | undefined> {
  try {
    if (!(await stat(file)).isFile()) throw new Error("not a file");
  } catch {
    void input.ui.warn(`Vern: cannot read "${file}".`);
    return undefined;
  }
  const result = await input.openBackup(file);
  if (result.kind === "refused") void input.ui.warn(result.message);
  return result.kind === "opened" ? result.fwdata : undefined;
}

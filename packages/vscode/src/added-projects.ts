import { resolve } from "node:path";

// The projects a person added beside the chosen one (`vern.grammarProjects`, #607). Only the setting changes; the
// extension's settings listener opens and lets go of the projects. Pure of `vscode`: the host passes the setting.

export type SettingScope = "global" | "workspace";

export interface ProjectListSetting {
  /** The lists as stored, not merged: the workspace's hides the user's. */
  inspect(): { global?: string[] | undefined; workspace?: string[] | undefined };
  /** A folder or workspace file is open, so there are workspace settings to write. */
  hasWorkspace(): boolean;
  write(scope: SettingScope, value: string[] | undefined): PromiseLike<void>;
}

const same = (a: string, b: string | undefined) => b !== undefined && resolve(a) === resolve(b);

/** The listed projects that were added: every entry but the chosen one, each once. */
export function addedProjects(listed: readonly string[], chosen: string | undefined): string[] {
  const out: string[] = [];
  for (const p of listed)
    if (p.trim() !== "" && !same(p, chosen) && !out.some((o) => same(o, p))) out.push(p);
  return out;
}

export class AddedProjects {
  readonly #setting: ProjectListSetting;
  /** Entries `add` wrote that have not opened yet, with what the written scope held before. */
  readonly #pending = new Map<string, { scope: SettingScope; before: string[] | undefined }>();

  constructor(setting: ProjectListSetting) {
    this.#setting = setting;
  }

  #listed(): string[] {
    const { global, workspace } = this.#setting.inspect();
    return workspace ?? global ?? [];
  }

  async add(path: string, chosen: string | undefined): Promise<"added" | "already"> {
    const listed = this.#listed();
    if (same(path, chosen) || listed.some((p) => same(path, p))) return "already";
    const scope = this.#setting.hasWorkspace() ? "workspace" : "global";
    // Before the write: the settings listener may try to open the project before the write resolves.
    this.#pending.set(path, { scope, before: this.#setting.inspect()[scope] });
    await this.#setting.write(scope, [...listed, path]);
    return "added";
  }

  /** `source` opened: true when `add` had just written it. */
  opened(source: string): boolean {
    return this.#pending.delete(source);
  }

  /** `source` could not be opened: an entry `add` had just written is taken out again. */
  async failed(source: string): Promise<void> {
    const wrote = this.#pending.get(source);
    if (!wrote) return;
    this.#pending.delete(source);
    const { global, workspace } = this.#setting.inspect();
    const now = (wrote.scope === "workspace" ? workspace : global) ?? [];
    const rest = now.filter((p) => p !== source);
    const inherited = wrote.scope === "workspace" ? (global ?? []) : [];
    const untouched =
      wrote.before === undefined &&
      rest.length === inherited.length &&
      rest.every((p, i) => p === inherited[i]);
    await this.#setting.write(wrote.scope, untouched ? undefined : rest);
  }

  async remove(path: string): Promise<void> {
    const { global, workspace } = this.#setting.inspect();
    const scope = workspace !== undefined ? "workspace" : "global";
    const rest = this.#listed().filter((p) => !same(p, path));
    // An empty workspace list is kept only where removing it would bring the user's own list back.
    const drop = rest.length === 0 && (scope === "global" || !global?.length);
    await this.#setting.write(scope, drop ? undefined : rest);
  }
}

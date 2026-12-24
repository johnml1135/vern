import { type CatalogProject, chooseGrammar } from "@vern/engine";
import { comparable } from "./backup.ts";
import { languageName } from "./spell-checker.ts";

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

const same = async (a: string, b: string | undefined) =>
  b !== undefined && (await comparable(a)) === (await comparable(b));

/** The entry of `list` that names the same file as `path`. */
async function find(list: readonly string[], path: string): Promise<string | undefined> {
  for (const p of list) if (await same(p, path)) return p;
  return undefined;
}

/** The listed projects that were added: every entry but the chosen one, each once. */
export async function addedProjects(
  listed: readonly string[],
  chosen: string | undefined,
): Promise<string[]> {
  const out: string[] = [];
  for (const p of listed)
    if (p.trim() !== "" && !(await same(p, chosen)) && !(await find(out, p))) out.push(p);
  return out;
}

/** Whether a change of the list brought an entry in, so a removal alone is not answered. */
export const addsEntry = (before: readonly string[], now: readonly string[]) =>
  now.some((p) => p.trim() !== "" && !before.includes(p));

type Named = CatalogProject & { name: string };

const and = (items: string[]) => new Intl.ListFormat("en").format(items);

/**
 * What to say once an added project is open (#612): its languages, and which of them the router still gives the
 * chosen project (`chooseGrammar`), so that a project that changes nothing there does not seem to have failed.
 */
export function addedMessage(added: Named, chosen: Named | undefined): string {
  // Audio and phonetic writing systems are not languages a person reads here, and have no name to show.
  const tags = added.vernacular.filter((t) => !/-(zxxx|fonipa|fonupa)(-|$)/i.test(t));
  const brought = tags.length
    ? `, for ${and(tags.map(languageName))}.`
    : ". It names no language of its own.";
  const toChosen = (t: string) =>
    chosen !== undefined &&
    chooseGrammar([t], [chosen, added], chosen.project)?.project === chosen.project;
  const covered = tags.filter(toChosen);
  // Text marked with the language alone (`sw` beside an added `sw-TZ`) may still be the chosen project's.
  const plain = [...new Set(tags.map((t) => t.split("-")[0] as string))].filter(
    (p) => !tags.includes(p) && !covered.some((c) => c.split("-")[0] === p) && toChosen(p),
  );
  const already = and(covered.map(languageName));
  return [
    `Vern: added ${added.name}${brought}`,
    tags.length && covered.length === tags.length ? "" : "Vern now uses it too.",
    covered.length
      ? `Your main project, ${chosen?.name}, already checks ${already}, so ${added.name} is not used for ${already}.`
      : "",
    plain.length
      ? `Text marked only as ${and(plain.map(languageName))} still goes to your main project, ${chosen?.name}.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export class AddedProjects {
  readonly #setting: ProjectListSetting;
  /** Entries `add` wrote that have not opened yet: the scope written, and whether it held no setting before. */
  readonly #pending = new Map<string, { scope: SettingScope; absent: boolean }>();
  #takingBack: Promise<void> = Promise.resolve();

  constructor(setting: ProjectListSetting) {
    this.#setting = setting;
  }

  /** The scope of the list in force: the workspace's, else the user's when it has entries, else neither. */
  #inForce(): SettingScope | undefined {
    const { global, workspace } = this.#setting.inspect();
    if (workspace !== undefined) return "workspace";
    return global?.length ? "global" : undefined;
  }

  #listed(): string[] {
    const { global, workspace } = this.#setting.inspect();
    return workspace ?? global ?? [];
  }

  /** Writes `path` to the list in force, unless it is the chosen project or in the list already. */
  async add(path: string, chosen: string | undefined): Promise<"added" | "already"> {
    const listed = this.#listed();
    if ((await same(path, chosen)) || (await find(listed, path))) return "already";
    const scope = this.#inForce() ?? (this.#setting.hasWorkspace() ? "workspace" : "global");
    const before = this.#setting.inspect()[scope];
    const absent =
      before === undefined ||
      [...this.#pending.values()].some((w) => w.scope === scope && w.absent);
    // Before the write: the settings listener may try to open the project before the write resolves.
    this.#pending.set(path, { scope, absent });
    try {
      await this.#setting.write(scope, [...listed, path]);
    } catch (e) {
      this.#pending.delete(path);
      throw e;
    }
    return "added";
  }

  /** `source` opened: the scope `add` had just written it to, else undefined. */
  opened(source: string): SettingScope | undefined {
    const scope = this.#pending.get(source)?.scope;
    this.#pending.delete(source);
    return scope;
  }

  /** `source` could not be opened: an entry `add` had just written is taken out again, and only that one. */
  failed(source: string): Promise<void> {
    // One at a time: a second failure must read what the first one wrote.
    const run = this.#takingBack.then(async () => {
      const wrote = this.#pending.get(source);
      if (!wrote) return;
      this.#pending.delete(source);
      const now = this.#setting.inspect()[wrote.scope];
      if (!now?.includes(source)) return;
      const rest = now.filter((p) => p !== source);
      await this.#setting.write(wrote.scope, rest.length === 0 && wrote.absent ? undefined : rest);
    });
    this.#takingBack = run.catch(() => undefined);
    return run;
  }

  async remove(path: string): Promise<void> {
    const { global, workspace } = this.#setting.inspect();
    const scope = workspace !== undefined ? "workspace" : "global";
    const rest: string[] = [];
    for (const p of this.#listed()) if (!(await same(p, path))) rest.push(p);
    // An empty workspace list is kept only where removing it would bring the user's own list back.
    const drop = rest.length === 0 && (scope === "global" || !global?.length);
    await this.#setting.write(scope, drop ? undefined : rest);
  }
}

export interface AddHost {
  /** A project is chosen: false with none, and after Close. */
  isChosen(): boolean;
  chosen(): string | undefined;
  /** Pick FieldWorks Project. */
  pickProject(): PromiseLike<string | undefined>;
  listed(): readonly string[];
  /** The sources of the added projects that are open. */
  open(): readonly string[];
  /** The list of projects, without `exclude`, and with a row for each of `unopened`. */
  choose(exclude: string[], unopened: string[]): Promise<string | undefined>;
  /** Opens the listed projects that are not open. */
  retry(): void;
  /** What to call a project, by its own file. */
  label(source: string): string;
  say(message: string): void;
}

/**
 * "Add Another FieldWorks Project" (#607). With no project chosen it is Pick. A project that is listed but did not
 * open is tried again and not written twice.
 */
export async function addProject(
  host: AddHost,
  added: AddedProjects,
  given?: string,
): Promise<string | undefined> {
  if (!host.isChosen()) return host.pickProject();
  const chosen = host.chosen();
  const open = [...(chosen ? [chosen] : []), ...host.open()];
  const unopened: string[] = [];
  for (const p of await addedProjects(host.listed(), chosen))
    if (!(await find(open, p))) unopened.push(p);
  const path = given ?? (await host.choose(open, unopened));
  if (!path) return undefined;
  if (await find(unopened, path)) {
    host.retry();
    return path;
  }
  if ((await added.add(path, chosen)) === "added") return path;
  host.say(`Vern: ${host.label((await find(open, path)) ?? path)} is already open.`);
  return undefined;
}

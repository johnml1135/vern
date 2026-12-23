import type { FwmdApi, WritingSystemMap, WritingSystemProvider } from "@vern/extract/fwmd-api";
import type { WsInfo } from "@vern/fieldworks/types";

/**
 * What the projects' writing-system files declare, the chosen project's first and then each other grammar project's
 * (#567): a tag a project before declares is left as that one has it. And nothing else: FWMD has its own defaults. Name and keyboard are
 * never sent. FieldWorks' LDML holds no language name, and its `sil:kbd` elements list keyboards known for the
 * language, not the one chosen for it (libpalaso keeps that choice outside the LDML).
 */
export function writingSystemMap(
  chosen: readonly WsInfo[],
  others: readonly (readonly WsInfo[])[] = [],
): WritingSystemMap {
  const map: WritingSystemMap = {};
  /** FWMD matches tags whatever their case. */
  const declared = new Set<string>();
  for (const list of [chosen, ...others]) {
    for (const w of list) {
      if (declared.has(w.id.toLowerCase()) || map[w.id] || (!w.fontFamily && !w.direction))
        continue;
      map[w.id] = {
        ...(w.fontFamily && { font: w.fontFamily }),
        ...(w.direction && { direction: w.direction }),
      };
    }
    for (const w of list) declared.add(w.id.toLowerCase());
  }
  return map;
}

/**
 * One line for each tag a later project declares with another font or direction than the one used, which is that of
 * the first project declaring the tag (#608). `lists` and `names` are in `writingSystemMap`'s order.
 */
export function writingSystemClashes(
  lists: readonly (readonly WsInfo[])[],
  names: readonly (string | undefined)[],
): string[] {
  const used = new Map<string, { at: number; w: WsInfo }>();
  const lines: string[] = [];
  for (const [at, list] of lists.entries()) {
    for (const w of list) {
      const first = used.get(w.id.toLowerCase());
      if (!first) used.set(w.id.toLowerCase(), { at, w });
      else if (
        first.at !== at &&
        ((w.fontFamily && w.fontFamily !== first.w.fontFamily) ||
          // A direction not declared is drawn left to right.
          (w.direction && w.direction !== (first.w.direction ?? "ltr")))
      )
        lines.push(
          `FieldWorks Markdown draws ${w.id} as ${names[first.at]} declares it; ${names[at]} declares another font or direction.`,
        );
    }
  }
  return lines;
}

export interface FwmdHost {
  /** FWMD when it is installed and enabled. */
  extension(): { activate(): PromiseLike<unknown> } | undefined;
  markdownOpen(): boolean;
  projectChosen(): boolean;
  writingSystems(): readonly WsInfo[];
  /** Those of each other open grammar project. */
  otherWritingSystems?(): readonly (readonly WsInfo[])[];
  /** The chosen project's name, then the others' in the same order. */
  projectNames?(): readonly (string | undefined)[];
  log(line: string): void;
  /** FWMD's API, once it is activated. */
  connected?(api: unknown): void;
  /** FWMD was removed or disabled. */
  removed?(): void;
}

const PREFIX = "FieldWorks Markdown does not get the project's writing systems:";

/** Keeps FWMD supplied with the open projects' writing systems; `update` whenever a `FwmdHost` answer changes. */
export class FwmdWritingSystems {
  private current: WritingSystemMap = {};
  private registration: { dispose(): void } | undefined;
  private connecting: Promise<void> | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly said = new Set<string>();
  private disposed = false;

  private readonly provider: WritingSystemProvider = {
    getWritingSystems: () => (Object.keys(this.current).length ? this.current : undefined),
    onDidChange: (listener) => {
      this.listeners.add(listener);
      return { dispose: () => void this.listeners.delete(listener) };
    },
  };

  private readonly host: FwmdHost;

  constructor(host: FwmdHost) {
    this.host = host;
  }

  update(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const chosen = this.host.projectChosen();
    const others = chosen ? (this.host.otherWritingSystems?.() ?? []) : [];
    const next = chosen ? writingSystemMap(this.host.writingSystems(), others) : {};
    if (others.length > 0 && this.host.extension())
      for (const line of writingSystemClashes(
        [this.host.writingSystems(), ...others],
        this.host.projectNames?.() ?? [],
      ))
        this.sayOnce(line);
    if (this.registration && !this.host.extension()) {
      this.registration.dispose();
      this.registration = undefined;
      this.host.removed?.();
    }
    if (JSON.stringify(next) !== JSON.stringify(this.current)) {
      this.current = next;
      for (const listener of this.listeners) listener();
    }
    // FWMD is not woken until there is something it would show: a chosen project and a Markdown document.
    if (!this.connecting && !this.registration && chosen && this.host.markdownOpen()) {
      this.connecting = this.connect().finally(() => {
        this.connecting = undefined;
      });
    }
    return this.connecting ?? Promise.resolve();
  }

  private async connect(): Promise<void> {
    const extension = this.host.extension();
    if (!extension) return this.say("it is not installed, or is disabled.");
    try {
      const api = (await extension.activate()) as Partial<FwmdApi> | undefined;
      if (this.disposed) return;
      if (api?.apiVersion !== 1 || typeof api.registerWritingSystems !== "function")
        return this.say("this version of it does not offer FwmdApi 1.");
      this.registration = api.registerWritingSystems(this.provider);
      this.host.connected?.(api);
    } catch (e) {
      this.say(`it failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private say(why: string): void {
    this.sayOnce(`${PREFIX} ${why}`);
  }

  private sayOnce(line: string): void {
    if (this.said.has(line)) return;
    this.said.add(line);
    this.host.log(line);
  }

  dispose(): void {
    this.disposed = true;
    this.registration?.dispose();
    this.registration = undefined;
    this.listeners.clear();
  }
}

import { matchWritingSystem } from "@vern/extract";
import type { FwmdApi, WritingSystemMap, WritingSystemProvider } from "@vern/extract/fwmd-api";
import type { WsInfo } from "@vern/fieldworks/types";

/**
 * Matches `tag` against `ids` using FWMD's writing-system rule, counting only `exact` and `implied-script`
 * as the same writing system. `region-ignored` is excluded because FWMD only borrows across regions when the
 * tag itself has no entry (`entryFor`), so a distinct region tag (e.g. `en-GB` alongside `en-US`) should stay
 * in the map and not be reported as a clash.
 */
function sameWritingSystem(
  tag: string,
  ids: Iterable<string>,
): { id: string; reason: "exact" | "implied-script" } | undefined {
  const match = matchWritingSystem(tag, ids);
  if (match.id !== undefined && (match.reason === "exact" || match.reason === "implied-script")) {
    return { id: match.id, reason: match.reason };
  }
  return undefined;
}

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
  const declared = new Set<string>();
  for (const list of [chosen, ...others]) {
    for (const w of list) {
      if (sameWritingSystem(w.id, declared) || map[w.id] || (!w.fontFamily && !w.direction))
        continue;
      map[w.id] = {
        ...(w.fontFamily && { font: w.fontFamily }),
        ...(w.direction && { direction: w.direction }),
      };
    }
    for (const w of list) declared.add(w.id);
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
      const match = sameWritingSystem(w.id, used.keys());
      const first = match ? used.get(match.id) : undefined;
      if (!first) used.set(w.id, { at, w });
      else if (first.at === at) {
        // Keep distinct implied-script tags declared by the same project so a later project compares against the exact entry FWMD picks.
        if (match?.reason === "implied-script") used.set(w.id, { at, w });
      } else if (
        (w.fontFamily && w.fontFamily !== first.w.fontFamily) ||
        // A direction not declared is drawn left to right.
        (w.direction && w.direction !== (first.w.direction ?? "ltr"))
      ) {
        const as =
          first.w.id.toLowerCase() === w.id.toLowerCase()
            ? `${names[first.at]} declares it`
            : `${names[first.at]} declares ${first.w.id}`;
        lines.push(
          `FieldWorks Markdown draws ${w.id} as ${as}; ${names[at]} declares another font or direction.`,
        );
      }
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

  /** The writing-system tags currently supplied to FieldWorks Markdown. */
  writingSystemIds(): string[] {
    return Object.keys(this.current);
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
      if (
        typeof api?.apiVersion !== "number" ||
        api.apiVersion < 1 ||
        typeof api.registerWritingSystems !== "function"
      )
        return this.say("this version of it does not offer FwmdApi 1 or newer.");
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

import { join } from "node:path";
import {
  type CostTable,
  importKmp,
  type KeyboardCostTable,
  type KeyboardCostTableRequest,
  KeyboardStore,
  type PanGlossEngine,
} from "@vern/engine";

export interface SpellKeyboardDeps {
  /** The extension's global storage directory. */
  storageDir: string;
  /** `vern.spell.keyboard`: BCP 47 tag -> CLDR layout id or `keyman:<id>`. */
  setting(): Record<string, string> | undefined;
  log(line: string): void;
  /** Tell the person once that an imported keyboard cannot give a layout (it is then not used). */
  warn?(message: string): void;
  /** The label of `lang` is known (or changed): the status bar can show it. */
  onResolved?(lang: string | undefined): void;
}

/** The part of an engine this needs: its state (the version that keys the cache) and `keyboardCostTable`. */
export type KeyboardAsker = Pick<PanGlossEngine, "state" | "keyboardCostTable">;

/**
 * A Keyman keyboard that PanGloss reads fewer plain keys from than this has no layout to read: a sequence-driven
 * keyboard (`sil_ipa`) answers a table of US characters with `kmx.keysRecovered === 0` and a note saying so. Vern's
 * import has always refused such a keyboard (fewer than 5 direct key rules).
 */
export const MIN_KMX_KEYS = 5;

type Answer =
  | { kind: "ok"; value: KeyboardCostTable }
  /** PanGloss maps no layout to it (`unknown_keyboard`). */
  | { kind: "unknown"; message: string }
  /** This PanGloss cannot build tables (`unsupported_op`, or an engine with no such method). */
  | { kind: "unavailable" }
  | { kind: "error"; message: string };

/** What the status bar knows of a language: PanGloss's answer, or that it named no keyboard. */
type Resolved =
  | { kind: "layout"; answer: KeyboardCostTable; note?: string }
  | { kind: "none"; note?: string };

/** One thing to ask PanGloss for a language, in order; the first that gives a table is used. */
interface Step {
  request: KeyboardCostTableRequest;
  /** Identifies the request without its bytes: the cache key. */
  key: string;
  /** Where the choice came from. */
  origin: "setting" | "language";
  /** The imported keyboard behind a `kmx` request. */
  imported?: { id: string; name: string; sha256: string };
}

function lookup<T>(map: Readonly<Record<string, T>> | undefined, tag: string): T | undefined {
  if (!map) return undefined;
  const parts = tag.split("-");
  for (let n = parts.length; n >= 1; n--) {
    const v = map[parts.slice(0, n).join("-")];
    if (v !== undefined) return v;
  }
  return undefined;
}

/**
 * The keyboard behind spell suggestions, with no `vscode` in it. Vern no longer builds a table: it names the keyboard
 * (the `vern.spell.keyboard` setting, else the language) and PanGloss answers `keyboardCostTable` with the table
 * (PanGloss #1052). The answers are kept in memory by engine version and request, so a language is asked once per
 * PanGloss. Imported Keyman keyboards (they are the user's files) stay in one shared folder, as the raw `.kmx`.
 *
 * A language PanGloss maps no keyboard to (`unknown_keyboard`) gets no table: nothing is defaulted to US QWERTY, which
 * would weigh the wrong slips. A request never names nothing.
 */
export class SpellKeyboard {
  readonly #deps: SpellKeyboardDeps;
  readonly #imports: KeyboardStore;
  readonly #answers = new Map<string, Promise<Answer>>();
  readonly #resolved = new Map<string, Resolved>();
  readonly #warned = new Set<string>();
  /** The version of the last engine seen ready: what an idle engine's cached answers are read at. */
  #lastVersion: string | undefined;

  constructor(deps: SpellKeyboardDeps) {
    this.#deps = deps;
    this.#imports = new KeyboardStore(join(deps.storageDir, "keyboards", "imported"));
  }

  /** The requests for a language, most wanted first: the explicit setting, then the language's own keyboard. */
  #steps(lang: string | undefined): { steps: Step[]; note?: string } {
    const steps: Step[] = [];
    let note: string | undefined;
    const wanted = lang ? lookup(this.#deps.setting(), lang) : undefined;
    if (wanted?.startsWith("keyman:")) {
      const k = this.#imports.imported(wanted.slice("keyman:".length));
      if (k) {
        steps.push({
          request: { kmx: k.kmx, keyboardId: k.id, keyboardVersion: k.version },
          key: `kmx:${k.id}@${k.version}#${k.sha256}`,
          origin: "setting",
          imported: { id: k.id, name: k.name, sha256: k.sha256 },
        });
      } else {
        note = `vern.spell.keyboard names ${wanted}, which is not imported (run "Vern: Import Keyman keyboard")`;
      }
    } else if (wanted) {
      steps.push({ request: { layout: wanted }, key: `layout:${wanted}`, origin: "setting" });
    }
    // Never `{}`: PanGloss would answer US QWERTY. With no language there is nothing to ask.
    if (lang)
      steps.push({ request: { language: lang }, key: `language:${lang}`, origin: "language" });
    return { steps, ...(note ? { note } : {}) };
  }

  /** The engine's version once it has started; undefined before, when nothing may be read from the cache. */
  #versionOf(engine: KeyboardAsker): string | undefined {
    const st = engine.state;
    if (st.kind !== "ready") return undefined;
    this.#lastVersion = st.engine?.version ?? "";
    return this.#lastVersion;
  }

  /**
   * One request's answer. With `cacheOnly` nothing is sent: an engine that is not ready is read at the last version
   * seen, and a miss is undefined.
   */
  #ask(engine: KeyboardAsker, step: Step, cacheOnly = false): Promise<Answer> | undefined {
    const before = this.#versionOf(engine);
    const cacheKey = (v: string) => `${v}\u0000${step.key}`;
    const at = before ?? (cacheOnly ? this.#lastVersion : undefined);
    if (at !== undefined) {
      const hit = this.#answers.get(cacheKey(at));
      if (hit) return hit;
    }
    if (cacheOnly) return undefined;
    const p = this.#fetch(engine, step);
    if (before !== undefined) this.#answers.set(cacheKey(before), p);
    void p.then((a) => {
      if (a.kind === "error") {
        if (before !== undefined) this.#answers.delete(cacheKey(before));
        return;
      }
      // The first ask starts the engine, so its version is known only now.
      const after = this.#versionOf(engine);
      if (before === undefined && after !== undefined) this.#answers.set(cacheKey(after), p);
    });
    return p;
  }

  async #fetch(engine: KeyboardAsker, step: Step): Promise<Answer> {
    if (typeof engine.keyboardCostTable !== "function") return { kind: "unavailable" };
    let r: Awaited<ReturnType<NonNullable<KeyboardAsker["keyboardCostTable"]>>>;
    try {
      r = await engine.keyboardCostTable(step.request);
    } catch (e) {
      return { kind: "error", message: (e as Error).message };
    }
    if (r.ok) return { kind: "ok", value: r.value };
    if (r.error.code === "unknown_keyboard") return { kind: "unknown", message: r.error.message };
    if (r.error.code === "unsupported_op") return { kind: "unavailable" };
    return { kind: "error", message: `${r.error.code}: ${r.error.message}` };
  }

  /**
   * The cost table for a language, asked of the project's PanGloss and kept by its version. None when no keyboard is
   * named for the language (the English fallback would weigh the wrong slips; it is sent only where the user picked
   * it with `vern.spell.keyboard`), when this PanGloss builds no tables, or on an error (logged, asked again next
   * time). Never rejects.
   */
  async costTable(
    engine: KeyboardAsker,
    lang: string | undefined,
    cacheOnly = false,
  ): Promise<CostTable | undefined> {
    const { steps, note: setNote } = this.#steps(lang);
    let note = setNote;
    if (note) this.#deps.log(`keyboard: ${note}`);
    for (const step of steps) {
      const asked = this.#ask(engine, step, cacheOnly);
      if (!asked) return undefined; // cache only, and not cached: the label stays as it was
      const a = await asked;
      if (a.kind === "unavailable") {
        // This PanGloss builds no tables (an older one, a wasm build): the label says none is weighed, not "asking".
        this.#set(lang, { kind: "none", note: "this PanGloss does not build keyboard tables" });
        return undefined;
      }
      if (a.kind === "error") {
        this.#deps.log(
          `keyboard: PanGloss could not build the table for ${step.key.split("#")[0]}: ${a.message}`,
        );
        return undefined;
      }
      if (a.kind === "unknown") {
        // Only a setting can name a layout PanGloss lacks; the language step is the end of the road.
        if (step.origin === "setting") {
          note = `vern.spell.keyboard names ${(step.request as { layout: string }).layout}, which is not a layout PanGloss has`;
          this.#deps.log(`keyboard: ${note}`);
        }
        continue;
      }
      const kmx = a.value.kmx;
      if (step.imported && kmx && kmx.keysRecovered < MIN_KMX_KEYS) {
        // A sequence-driven keyboard such as sil_ipa: PanGloss answers a table of US characters and says why.
        const why =
          kmx.notes.join(" ") || "a sequence-driven or mnemonic keyboard has no key layout";
        note = `${step.imported.name} has no direct key rules to read (PanGloss read ${kmx.keysRecovered} keys: ${why})`;
        this.#deps.log(`keyboard: ${note}`);
        if (!this.#warned.has(step.imported.sha256)) {
          this.#warned.add(step.imported.sha256);
          this.#deps.warn?.(
            `Vern: the Keyman keyboard ${step.imported.name} is not used for spelling: ${note}. The language's own keyboard is used instead.`,
          );
        }
        continue;
      }
      this.#set(lang, { kind: "layout", answer: a.value, ...(note ? { note } : {}) });
      return a.value.costTable;
    }
    this.#set(lang, { kind: "none", ...(note ? { note } : {}) });
    return undefined;
  }

  /**
   * Name a language's keyboard for the status bar without waking anything: a ready engine is asked (the answer is
   * kept by its version), an idle one only has its kept answers read. Never starts a PanGloss; the table a
   * suggestion needs is `costTable`'s, asked when it is wanted.
   */
  async warm(engine: KeyboardAsker, lang: string | undefined): Promise<void> {
    await this.costTable(engine, lang, engine.state.kind !== "ready");
  }

  #set(lang: string | undefined, r: Resolved): void {
    const key = lang ?? "";
    const was = this.#resolved.get(key);
    this.#resolved.set(key, r);
    if (JSON.stringify(was) !== JSON.stringify(r)) this.#deps.onResolved?.(lang);
  }

  /** Forget what the status bar knows (a setting or an import changed it); the answers PanGloss gave stay. */
  forget(): void {
    this.#resolved.clear();
  }

  /** What the status bar shows for a language: what PanGloss answered, or a placeholder until it has. */
  label(lang: string | undefined): { text: string; tooltip: string } {
    const r = this.#resolved.get(lang ?? "");
    const click = "Click to import a Keyman keyboard.";
    if (!r)
      return {
        text: "$(keyboard) Keyboard",
        tooltip: `Spell suggestions weigh typing slips by the keyboard PanGloss maps to ${lang ?? "the language"}; it is named once the project's PanGloss has answered. ${click}`,
      };
    const why = r.note ? ` ${r.note}.` : "";
    if (r.kind === "none")
      return {
        text: "$(keyboard) US QWERTY",
        tooltip: `Spell suggestions are not weighted by typing slips: no keyboard is named for ${lang ?? "the language"}.${why} ${click}`,
      };
    const a = r.answer;
    const reason = {
      layout: "set by vern.spell.keyboard",
      kmx: "an imported Keyman keyboard, set by vern.spell.keyboard",
      language: a.uncertain ? "chosen for the language (unconfirmed)" : "chosen for the language",
      default: "not named for the language",
    }[a.chosenBy];
    return {
      text: `$(keyboard) ${a.layoutName}`,
      tooltip: `Spell suggestions weigh typing slips for ${a.layout}: ${reason}.${why} ${click}`,
    };
  }

  /** Reads a .kmp the user picked and keeps it for `keyman:<id>` settings. Throws `KeyboardImportError` on unsafe input. */
  importKmp(bytes: Uint8Array): { id: string; name: string } {
    const r = importKmp(bytes);
    this.#imports.saveImported({
      id: r.id,
      name: r.name,
      version: r.version,
      sha256: r.sha256,
      kmx: r.kmx.toString("base64"),
    });
    return { id: `keyman:${r.id}`, name: r.name };
  }
}

/**
 * The status bar's keyboard for the language of a document's findings. The engine is fetched after the first
 * `show`, and a later call (another language, none at all) wins over an earlier one whose engine arrives late.
 */
export function keyboardShower(
  keyboard: { show(lang: string | undefined, engine?: KeyboardAsker): void },
  engineOf: (project: string) => Promise<KeyboardAsker | undefined>,
): (named: { lang: string; project: string } | undefined) => void {
  let latest = 0;
  return (named) => {
    const mine = ++latest;
    keyboard.show(named?.lang);
    if (!named) return;
    void engineOf(named.project).then((e) => {
      if (e && mine === latest) keyboard.show(named.lang, e);
    });
  };
}

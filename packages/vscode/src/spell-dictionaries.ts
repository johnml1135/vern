import { join } from "node:path";
import {
  chooseSource,
  type DictionaryEntry,
  type DictionaryList,
  type DictionaryPack,
  DictionaryStore,
  dictionaryFor,
  type FetchBytes,
  PINNED_DICTIONARIES,
  parseSourceOverrides,
  type SpellSource,
} from "@vern/engine";

export interface SpellDictionariesDeps {
  /** The extension's global storage directory; dictionaries live under `dictionaries/` and are never bundled. */
  storageDir: string;
  /** `vern.spell.sources`, raw. */
  setting(): unknown;
  /** Testing seam: the pinned list. */
  list?: DictionaryList;
  /** Languages whose offer was declined, kept across sessions (the extension's global state). Default: this session only. */
  declined?: { get(): readonly string[]; set(tags: readonly string[]): unknown };
}

/** What a person answered to the licence prompt: yes, no (remembered), or dismissed it (asked again next session). */
export type OfferAnswer = "yes" | "no" | undefined;

/**
 * Which source each language gets and which dictionary packs are on disk, with no `vscode` in it. One source per
 * language: `vern.spell.sources` first, else the project's grammar, else an installed Hunspell dictionary, else none.
 */
export class SpellDictionaries {
  readonly #deps: SpellDictionariesDeps;
  readonly store: DictionaryStore;

  constructor(deps: SpellDictionariesDeps) {
    this.#deps = deps;
    this.store = new DictionaryStore(join(deps.storageDir, "dictionaries"));
  }

  get #list(): DictionaryList {
    return this.#deps.list ?? PINNED_DICTIONARIES;
  }

  /** The source of a project language. A routed word's project always has a grammar. */
  sourceOf(lang: string | undefined, hasGrammar = true): SpellSource {
    return chooseSource(lang, {
      hasGrammar,
      overrides: parseSourceOverrides(this.#deps.setting()),
      hasDictionary: (t) => this.store.packFor(t, this.#list) !== undefined,
    });
  }

  /** The packs PanGloss is handed: every installed one except a language `vern.spell.sources` sends elsewhere. */
  packs(): DictionaryPack[] {
    const overrides = parseSourceOverrides(this.#deps.setting());
    return this.store.installed(this.#list).filter((p) => {
      const c = overrides.get(p.language.toLowerCase());
      return c !== "grammar" && c !== "off";
    });
  }

  /**
   * The dictionary a span's ordered languages stand for, when a language has one pinned or installed (the first that
   * does): its tag. Undefined for a language with no dictionary at all, which stays unchecked and quiet.
   */
  tagOf(languages: readonly string[]): string | undefined {
    const overrides = parseSourceOverrides(this.#deps.setting());
    for (const l of languages) {
      const entry = dictionaryFor(l, this.#list);
      // A language set to off is not read at all.
      if (
        overrides.get(l.toLowerCase()) === "off" ||
        overrides.get((entry?.tag ?? "").toLowerCase()) === "off"
      )
        continue;
      if (entry) return entry.tag;
      if (this.store.packFor(l, this.#list)) return l;
    }
    return undefined;
  }

  // Languages asked this session (a prompt is shown, or was dismissed), so many open files raise one prompt.
  readonly #asked = new Map<string, Promise<void>>();
  readonly #declinedNow = new Set<string>();

  /**
   * First need of a pinned dictionary for a language with no grammar: shows the licence once per language per session
   * through `ask`, installs on yes through `install`, and remembers a no for good (re-offered through "Download spelling
   * dictionary..."). Returns false when there is nothing to offer (no pinned entry, already installed, or the setting
   * says otherwise), true when an offer was made now or earlier. `note` gets the one quiet line for a declined language.
   */
  offer(
    tag: string,
    h: {
      ask(notice: string, entry: DictionaryEntry): Promise<OfferAnswer>;
      install(entry: DictionaryEntry): Promise<void>;
      note(line: string): void;
    },
  ): boolean {
    const entry = dictionaryFor(tag, this.#list);
    if (!entry || this.store.packFor(tag, this.#list)) return false;
    if (parseSourceOverrides(this.#deps.setting()).has(tag.toLowerCase())) return false;
    const declined = new Set(this.#deps.declined?.get() ?? []);
    if (declined.has(entry.tag) || this.#declinedNow.has(entry.tag)) {
      if (!this.#asked.has(entry.tag)) {
        this.#asked.set(entry.tag, Promise.resolve());
        h.note(
          `Vern spell: ${entry.tag} has no grammar and you declined its dictionary; not checked. Use "Download spelling dictionary…" to install it.`,
        );
      }
      return true;
    }
    if (this.#asked.has(entry.tag)) return true;
    this.#asked.set(
      entry.tag,
      (async () => {
        const answer = await h.ask(this.licenceNotice(entry), entry);
        if (answer === "yes") {
          try {
            await h.install(entry);
          } catch {
            // The installer says why; the language is not asked again this session.
          }
        } else if (answer === "no") {
          this.#declinedNow.add(entry.tag);
          h.note(
            `Vern spell: ${entry.tag} has no grammar and its dictionary was declined; not checked. Use "Download spelling dictionary…" to install it.`,
          );
          // Read the stored list now, not the one seen when the offer began: two declines in one run both persist.
          const stored = this.#deps.declined?.get() ?? [];
          await this.#deps.declined?.set([...new Set([...stored, entry.tag])]);
        }
      })(),
    );
    return true;
  }

  /** A download or "add files" succeeded for `tag`: it is no longer declined. */
  accepted(tag: string): void {
    this.#declinedNow.delete(tag);
    const d = this.#deps.declined;
    if (d?.get().includes(tag)) void d.set(d.get().filter((t) => t !== tag));
  }

  entryFor(tag: string): DictionaryEntry | undefined {
    return dictionaryFor(tag, this.#list);
  }

  entries(): readonly DictionaryEntry[] {
    return this.#list.dictionaries;
  }

  /** The licence notice shown before a download, with what is fetched. */
  licenceNotice(d: DictionaryEntry): string {
    const kb = Math.round((d.aff.bytes + d.dic.bytes) / 1024);
    return `Download the ${d.tag} spelling dictionary (${d.package} ${d.version}, about ${kb} KB)? Its licence is ${d.licence}. It is stored in Vern's extension storage, not in your project.`;
  }

  /** Download one entry (the caller has shown the licence and been told yes). */
  download(d: DictionaryEntry, fetchBytes: FetchBytes): Promise<DictionaryPack> {
    return this.store.download(d, fetchBytes, this.#list);
  }
}

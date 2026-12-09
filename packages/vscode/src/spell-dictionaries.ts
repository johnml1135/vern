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
}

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

  /** The packs PanGloss is handed: those of every language whose source is `dictionary`. */
  packs(): DictionaryPack[] {
    const out: DictionaryPack[] = [];
    for (const tag of parseSourceOverrides(this.#deps.setting()).keys()) {
      if (this.sourceOf(tag) !== "dictionary") continue;
      const p = this.store.packFor(tag, this.#list);
      if (p) out.push(p);
    }
    return out;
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

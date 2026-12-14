import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  type CostTable,
  importKmp,
  KeyboardStore,
  type ResolvedKeyboard,
  resolveKeyboard,
} from "@vern/engine";

export interface SpellKeyboardDeps {
  /** The extension's global storage directory. */
  storageDir: string;
  /** `vern.spell.keyboard`: BCP 47 tag -> layout id or `keyman:<id>`. */
  setting(): Record<string, string> | undefined;
  log(line: string): void;
}

/**
 * The keyboard behind spell suggestions, with no `vscode` in it: resolves a language to a keyboard (setting, then
 * layouts.json, then US QWERTY), keeps imported Keyman keyboards in one shared folder (they are the user's files)
 * and each project's built cost tables in a folder of its own.
 */
export class SpellKeyboard {
  readonly #deps: SpellKeyboardDeps;
  readonly #imports: KeyboardStore;
  readonly #projects = new Map<string, KeyboardStore>();

  constructor(deps: SpellKeyboardDeps) {
    this.#deps = deps;
    this.#imports = new KeyboardStore(join(deps.storageDir, "keyboards", "imported"));
  }

  resolve(lang: string | undefined): ResolvedKeyboard {
    return resolveKeyboard(lang, {
      setting: this.#deps.setting(),
      imported: (id) => this.#imports.imported(id),
    });
  }

  /**
   * The cost table for a project and language: cached per project by source sha256 or layout id and version.
   * None when no keyboard is named for the language (the English fallback would weigh the wrong slips); the
   * fallback layout is used only where the user picked it with `vern.spell.keyboard`.
   */
  costTable(project: string, lang: string | undefined): CostTable | undefined {
    const r = this.resolve(lang);
    if (r.note) this.#deps.log(`keyboard: ${r.note}`);
    if (r.origin === "default") return undefined;
    const key = createHash("sha256").update(project).digest("hex").slice(0, 16);
    let store = this.#projects.get(key);
    if (!store) {
      store = new KeyboardStore(join(this.#deps.storageDir, "keyboards", key));
      this.#projects.set(key, store);
    }
    return store.tableFor(r.layout);
  }

  /** What the status bar shows for a language. */
  label(lang: string | undefined): { text: string; tooltip: string } {
    const r = this.resolve(lang);
    const why = {
      setting: "set by vern.spell.keyboard",
      "layouts.json": r.uncertain
        ? "chosen for the language (unconfirmed)"
        : "chosen for the language",
      default: "none named for the language, so suggestions are not weighted by typing slips",
    }[r.origin];
    return {
      text: `$(keyboard) ${r.layout.name}`,
      tooltip: `Spell suggestions weigh typing slips for ${r.layout.id}: ${why}.${r.note ? ` ${r.note}.` : ""} Click to import a Keyman keyboard.`,
    };
  }

  /** Reads a .kmp the user picked and keeps it for `keyman:<id>` settings. Throws `KeyboardImportError` on unsafe input. */
  importKmp(bytes: Uint8Array): { id: string; name: string } {
    const r = importKmp(bytes);
    this.#imports.saveImported(r.layout);
    return { id: r.layout.id, name: r.layout.name };
  }
}

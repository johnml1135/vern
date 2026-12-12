// cSpell (Code Spell Checker) flags every vernacular word as unknown. vern offers, on a click, one workspace
// setting that makes cSpell skip the project's vernacular scripts; it never writes a setting on its own.
// Pure of `vscode`: the host passes `CspellDeps`.

/** The id of the cSpell extension; the setting is only offered when it is installed. */
export const CSPELL_EXTENSION = "streetsidesoftware.code-spell-checker";
export const CSPELL_SECTION = "cSpell";
export const CSPELL_KEY = "ignoreRegExpList";

/**
 * cSpell reads a string `/pattern/flags` as a regular expression (its default flags are `gu`, so `\p{Script=...}`
 * works). The class holds the scripts' letters and marks plus the joiners that sit inside words.
 */
export function ignorePattern(scripts: readonly string[]): string {
  const classes = scripts.map((s) => `\\p{Script=${s}}`).join("");
  return `/[${classes}\\p{M}\\u200C\\u200D]+/gu`;
}

export interface CspellUi {
  /** A modal question; true when the person clicked the button. */
  confirm(message: string, detail: string, button: string): Promise<boolean>;
  info(message: string): void;
}

export interface CspellDeps {
  /** Unicode script names of the open project's vernacular writing systems. */
  scripts(): readonly string[];
  installed(): boolean;
  /** A folder is open, so a workspace setting has somewhere to go. */
  hasWorkspace(): boolean;
  /** The workspace's own `cSpell.ignoreRegExpList` (not the user's), empty when unset. */
  existing(): readonly string[];
  write(list: string[]): Promise<void>;
  ui: CspellUi;
}

export type CspellOutcome =
  | "written"
  | "already"
  | "declined"
  | "no-scripts"
  | "no-workspace"
  | "not-installed";

export const WRITE = "Write workspace setting";

export async function offerCspellIgnore(d: CspellDeps): Promise<CspellOutcome> {
  if (!d.installed()) {
    d.ui.info("Vern: cSpell is not installed, so there is nothing to change.");
    return "not-installed";
  }
  const scripts = [...d.scripts()];
  if (scripts.length === 0) {
    d.ui.info("Vern: open a project first, so Vern knows which scripts its language uses.");
    return "no-scripts";
  }
  if (!d.hasWorkspace()) {
    d.ui.info("Vern: open a folder first; the setting is written to the workspace.");
    return "no-workspace";
  }
  const pattern = ignorePattern(scripts);
  const existing = d.existing();
  if (existing.includes(pattern)) {
    d.ui.info("Vern: this workspace already tells cSpell to skip the vernacular scripts.");
    return "already";
  }
  const latin = scripts.includes("Latn");
  const detail =
    `Adds this to ${CSPELL_SECTION}.${CSPELL_KEY} in the workspace settings (.vscode/settings.json):\n\n${pattern}\n\n` +
    `cSpell then skips words in ${scripts.join(", ")}. Vern's own spell check is not affected.` +
    (latin ? "\n\nLatin script is also English: cSpell will skip English words here too." : "");
  if (!(await d.ui.confirm("Stop cSpell flagging vernacular words?", detail, WRITE))) {
    return "declined";
  }
  await d.write([...existing, pattern]);
  return "written";
}

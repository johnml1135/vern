/**
 * Which documents a person is looking at, from the editor tabs and not from the text editors alone: a document
 * open only in a custom editor (the live Guide editor) has no text editor but is as shown as one in a tab.
 * vscode-free; `features/shown-documents.ts` reads the tabs and feeds this.
 */

/** The live Guide editor's `customEditors` viewType (the only custom editor that shows a document as vern reads it). */
export const LIVE_GUIDE_VIEW_TYPE = "vern.fwmdLive";

/**
 * What a tab holds, reduced to what decides whether a document is shown. Left out on purpose: notebook, multi-diff and
 * webview tabs (a Guide is none of them; notebook cell editors still reach the lens and spell as visible text editors).
 */
export type TabInputView =
  | { readonly kind: "text"; readonly uri: string }
  | { readonly kind: "diff"; readonly original: string; readonly modified: string }
  | { readonly kind: "custom"; readonly uri: string; readonly viewType: string }
  | { readonly kind: "other" };

export interface TabGroupView {
  readonly tabs: readonly { readonly input: TabInputView; readonly isActive: boolean }[];
}

const urisOf = (input: TabInputView): string[] => {
  switch (input.kind) {
    case "text":
      return [input.uri];
    case "diff":
      return [input.original, input.modified];
    case "custom":
      return input.viewType === LIVE_GUIDE_VIEW_TYPE ? [input.uri] : [];
    case "other":
      return [];
  }
};

/** Uris (as strings) of the documents in the active tab of some group; a tab behind another is not shown, as a hidden text editor is not visible. */
export function shownIn(groups: readonly TabGroupView[]): ReadonlySet<string> {
  const uris = new Set<string>();
  for (const g of groups)
    for (const tab of g.tabs) if (tab.isActive) for (const u of urisOf(tab.input)) uris.add(u);
  return uris;
}

/**
 * Which live copy of a Guide takes a reveal (#273): the one in the column the click opened its text editor in (the
 * active group), else the copy last focused, which is last in `copies`.
 */
export function pickCopy<T>(
  copies: readonly T[],
  columnOf: (copy: T) => number | undefined,
  column: number | undefined,
): T | undefined {
  return (
    (column === undefined ? undefined : copies.find((c) => columnOf(c) === column)) ?? copies.at(-1)
  );
}

/**
 * Whether the host replaces a dirty text tab with another editor of the same document without the "Save changes?"
 * prompt (#399). VS Code's `reopenActiveEditorWith` sets `forceReplaceDirty` for a text document with unsaved changes
 * from microsoft/vscode commit "Don't show extra save dialog when switching dirty editor to md preview" (2026-05-05),
 * first released in 1.119.0; 1.118.0 and older do not, and there "Don't Save" reverts the document the live editor
 * shares. `engines.vscode` stays ^1.100.
 */
export function replacesDirtyTextTab(version: string): boolean {
  const [major, minor] = version.split(".").map((n) => Number.parseInt(n, 10));
  if (major === undefined || minor === undefined || Number.isNaN(major) || Number.isNaN(minor))
    return false;
  return major > 1 || (major === 1 && minor >= 119);
}

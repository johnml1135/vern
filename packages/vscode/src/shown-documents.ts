/**
 * Which documents a person is looking at, from the editor tabs and not from the text editors alone: the active tab of
 * each group, a text editor or a diff. vscode-free; `features/shown-documents.ts` reads the tabs and feeds this.
 */

/**
 * What a tab holds, reduced to what decides whether a document is shown. Left out on purpose: notebook, multi-diff and
 * webview and custom-editor tabs (notebook cell editors still reach the lens and spell as visible text editors).
 */
export type TabInputView =
  | { readonly kind: "text"; readonly uri: string }
  | { readonly kind: "diff"; readonly original: string; readonly modified: string }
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

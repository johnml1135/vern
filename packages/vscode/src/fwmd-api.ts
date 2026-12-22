// The part of FieldWorks Markdown's (johnml1135.fwmd) FwmdApi v1 that vern uses, copied because its types are not on
// npm. Source: johnml1135/Fieldworks-Markdown, packages/vscode/src/api.ts and ws-registry.ts, at the commit pinned in
// fwmd.pin.json. FWMD 0.2.0 has no live editors and users may have it, so test for the members (`Editors.attach`).
import type * as vscode from "vscode";

export interface WritingSystemOverride {
  font?: string;
  direction?: "ltr" | "rtl";
}

/** Keyed by BCP 47 tag, which FWMD matches case-insensitively. */
export type WritingSystemMap = Record<string, WritingSystemOverride>;

export interface WritingSystemProvider {
  getWritingSystems(documentUri?: string): WritingSystemMap | undefined;
  onDidChange?(listener: () => void): { dispose(): void };
}

export type PickerKind = "link" | "morpheme" | "gloss" | "picture";

export interface PickerRequest {
  kind: PickerKind;
  lang?: string;
  word?: string;
  morpheme?: string;
  query?: string;
  currentHref?: string;
  currentGuid?: string;
}

export interface PickerResult {
  text?: string;
  gloss?: string;
  pos?: string;
  href?: string;
  /** For `gloss` and `morpheme`: the sense's GUID, written to the `\\sn` tier; without one FWMD writes `*`. */
  guid?: string;
}

export interface PickerApi {
  registerPicker(
    kind: PickerKind,
    provider: (request: PickerRequest) => Promise<PickerResult | null>,
  ): { dispose(): void };
}

export interface FwmdApi {
  readonly apiVersion: 1;
  registerWritingSystems(provider: WritingSystemProvider): { dispose(): void };
}

/** One Rich editor panel: an immutable snapshot whose positions fit `document` at `documentVersion`. */
export interface LiveEditor {
  readonly document: vscode.TextDocument;
  readonly documentVersion: number;
  readonly selection: vscode.Selection;
  /** Whole blocks; empty while the panel is hidden. */
  readonly visibleRanges: readonly vscode.Range[];
  readonly viewColumn: vscode.ViewColumn | undefined;
}

/** The members of FwmdApi that follow and drive the Rich editor. */
export interface LiveApi {
  readonly visibleLiveEditors: readonly LiveEditor[];
  readonly onDidChangeVisibleLiveEditors: vscode.Event<readonly LiveEditor[]>;
  getActiveLiveEditor(): LiveEditor | undefined;
  readonly onDidChangeActiveLiveEditor: vscode.Event<LiveEditor | undefined>;
  readonly onDidChangeLiveEditorSelection: vscode.Event<LiveEditor>;
  readonly onDidChangeLiveEditorVisibleRanges: vscode.Event<LiveEditor>;
  revealRange(uri: vscode.Uri, range: vscode.Range): Promise<boolean>;
}

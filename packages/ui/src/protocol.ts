import type { WordAnalysis } from "@vern/engine";
import type { Entry, WsInfo } from "@vern/fieldworks/types";
import type { FwmdDocument, GuideChecks } from "@vern/fwmd";

/** One word of a selection: light results carry only a status, full ones the morphs. */
export interface SelectionItem {
  word: string;
  analysis: WordAnalysis;
}

export interface SelectionState {
  items: SelectionItem[];
  /** `full` for up to 50 unique words, `light` (status dots only) beyond that. */
  mode: "full" | "light";
  /** A text selection, or a whole document (always `light`, L1). */
  scope?: "selection" | "document";
  done: number;
  total: number;
}

/** Everything the analysis panel draws, as plain JSON. */
export interface PanelState {
  /** Project name, for `silfw:` links. */
  project?: string;
  ws: WsInfo[];
  /** The word being shown, in full detail. */
  analysis?: WordAnalysis;
  selection?: SelectionState;
  busy?: boolean;
  /** An engine or project problem, shown instead of an analysis. */
  message?: string;
}

/** Typed RPC between a webview and its host. Types only: every host reuses them. */
export interface Api {
  /** The state the host last computed for this panel. */
  "analysis.current": { params: undefined; result: PanelState };
  /** Entry for a morph click; the host reads it from the project index. */
  "entry.get": { params: { id: string }; result: Entry | undefined };
  /** Copy a `silfw:` link to the clipboard; the host owns the clipboard. */
  "link.copy": { params: { link: string }; result: null };
  /** Show one word of a selection in full. */
  "analysis.show": { params: { word: string }; result: null };
  /** The Guide draft the preview shows, parsed by the host from the editor buffer. */
  "guide.current": { params: undefined; result: GuidePreview | undefined };
  /** Read-only checks of the previewed draft's `{.interlinear}` examples (vern #14); slower than `guide.current`, so asked separately. `undefined` when `revision` is no longer the draft's. */
  "guide.checks": {
    params: { revision: number; uri: string };
    result: GuideChecksReply | undefined;
  };
  /** The preview was scrolled: reveal the source of this top-level block in the editor. Does nothing when the draft is not visible in an editor. */
  "guide.reveal": { params: { block: number }; result: null };
}

/** The checks of one draft revision; the view shows them only against that revision. */
export interface GuideChecksReply {
  revision: number;
  uri: string;
  checks: GuideChecks;
}

export interface GuidePreview {
  document: FwmdDocument;
  /** The editor document's version; it grows with every edit. */
  revision: number;
  /** The file name, for the preview's title. */
  name: string;
  /** The draft's document uri; checks are shown only for the draft they were made for. */
  uri: string;
}

export type Method = keyof Api;

export type RpcRequest<K extends Method = Method> = {
  id: number;
  method: K;
  params: Api[K]["params"];
};

export type RpcResponse =
  | { id: number; result: unknown; error?: undefined }
  | { id: number; error: string; result?: undefined };

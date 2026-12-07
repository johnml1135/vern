import type { WordAnalysis } from "@vern/engine";
import type { FwmdDocument } from "@vern/fwmd";

/** Typed RPC between a webview and its host. Types only: every host reuses them. */
export interface Api {
  /** The analysis the host last computed for this panel, if any. */
  "analysis.current": { params: undefined; result: WordAnalysis | undefined };
  /** The Guide draft the preview shows, parsed by the host from the editor buffer. */
  "guide.current": { params: undefined; result: GuidePreview | undefined };
}

export interface GuidePreview {
  document: FwmdDocument;
  /** The editor document's version; it grows with every edit. */
  revision: number;
  /** The file name, for the preview's title. */
  name: string;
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

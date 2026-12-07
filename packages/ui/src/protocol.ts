import type { WordAnalysis } from "@vern/engine";

/** Typed RPC between a webview and its host. Types only: every host reuses them. */
export interface Api {
  /** The analysis the host last computed for this panel, if any. */
  "analysis.current": { params: undefined; result: WordAnalysis | undefined };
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

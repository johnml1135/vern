import type { WordAnalysis } from "@vern/engine";

/** Typed RPC between a webview and its host. Types only: every host reuses them. */
export interface Api {
  "analysis.sample": { params: undefined; result: WordAnalysis };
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

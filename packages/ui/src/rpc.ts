import type { Api, Method, RpcRequest, RpcResponse } from "./protocol.ts";

export type Post = (message: unknown) => void;
export type Listen = (cb: (message: unknown) => void) => () => void;

export interface RpcClient {
  call<K extends Method>(method: K, params: Api[K]["params"]): Promise<Api[K]["result"]>;
  dispose(): void;
}

export function createRpcClient(post: Post, listen: Listen): RpcClient {
  let next = 1;
  const pending = new Map<number, { resolve: (v: never) => void; reject: (e: Error) => void }>();
  const off = listen((m) => {
    const r = m as Partial<RpcResponse> | null;
    if (!r || typeof r.id !== "number") return;
    const p = pending.get(r.id);
    if (!p) return;
    pending.delete(r.id);
    if (typeof r.error === "string") p.reject(new Error(r.error));
    else p.resolve(r.result as never);
  });
  return {
    call(method, params) {
      const id = next++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        post({ id, method, params } satisfies RpcRequest<typeof method>);
      });
    },
    dispose: off,
  };
}

/** A host serves the methods its webview calls; the others answer "unknown method". */
export type Handlers = {
  [K in Method]?: (params: Api[K]["params"]) => Promise<Api[K]["result"]> | Api[K]["result"];
};

/**
 * Returns a function to feed incoming messages to; replies go through `post`. `onCall` hears the name of
 * every request that reaches a handler, in order, before the handler runs (the one place calls are recorded).
 */
export function createRpcServer(
  handlers: Handlers,
  post: Post,
  onCall?: (method: Method) => void,
): (message: unknown) => void {
  return (message) => {
    const req = message as Partial<RpcRequest> | null;
    if (!req || typeof req.id !== "number" || typeof req.method !== "string") return;
    const id = req.id;
    const handler = handlers[req.method] as ((p: unknown) => unknown) | undefined;
    if (!handler) {
      post({ id, error: `unknown method ${req.method}` } satisfies RpcResponse);
      return;
    }
    onCall?.(req.method as Method);
    Promise.resolve()
      .then(() => handler(req.params))
      .then(
        (result) => post({ id, result } satisfies RpcResponse),
        (e: unknown) =>
          post({ id, error: e instanceof Error ? e.message : String(e) } satisfies RpcResponse),
      );
  };
}

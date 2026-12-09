import { describe, expect, it } from "vitest";
import { createRpcClient, createRpcServer, type Handlers } from "./rpc.ts";
import { sampleState } from "./sample.ts";

function wire(partial: Partial<Handlers>) {
  const handlers = partial as Handlers;
  let toClient: (m: unknown) => void = () => {};
  const serve = createRpcServer(handlers, (m) => queueMicrotask(() => toClient(m)));
  const client = createRpcClient(
    (m) => queueMicrotask(() => serve(m)),
    (cb) => {
      toClient = cb;
      return () => {};
    },
  );
  return client;
}

describe("typed rpc", () => {
  it("round-trips a call", async () => {
    const client = wire({ "analysis.current": () => sampleState });
    expect(await client.call("analysis.current", undefined)).toEqual(sampleState);
  });

  it("turns a handler failure into a rejection", async () => {
    const client = wire({
      "analysis.current": () => {
        throw new Error("boom");
      },
    });
    await expect(client.call("analysis.current", undefined)).rejects.toThrow("boom");
  });

  it("reports each call that reaches a handler, in order, and not an unknown method", async () => {
    const calls: string[] = [];
    const handlers: Handlers = { "analysis.current": () => sampleState, "link.copy": () => null };
    let toClient: (m: unknown) => void = () => {};
    const serve = createRpcServer(
      handlers,
      (m) => queueMicrotask(() => toClient(m)),
      (m) => calls.push(m),
    );
    const client = createRpcClient(
      (m) => queueMicrotask(() => serve(m)),
      (cb) => {
        toClient = cb;
        return () => {};
      },
    );
    await client.call("link.copy", { link: "x" });
    await client.call("analysis.current", undefined);
    await client.call("entry.get", { id: "e" }).catch(() => undefined);
    expect(calls).toEqual(["link.copy", "analysis.current"]);
  });
});

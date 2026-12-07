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
});

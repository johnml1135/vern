import { describe, expect, it, vi } from "vitest";
import { PoolHolder } from "./pool-holder.ts";

interface FakePool {
  id: number;
  disposed: boolean;
  dispose(): Promise<void>;
}

function setup() {
  const pools: FakePool[] = [];
  const gates: Array<() => void> = [];
  const holder = new PoolHolder<FakePool, number>(async () => {
    const pool: FakePool = {
      id: pools.length,
      disposed: false,
      dispose: async () => {
        pool.disposed = true;
      },
    };
    pools.push(pool);
    await new Promise<void>((r) => gates.push(r));
    return { pool, router: pool.id };
  });
  return { holder, pools, gates };
}

describe("PoolHolder", () => {
  it("shares one pool between concurrent callers", async () => {
    const { holder, pools, gates } = setup();
    const a = holder.get();
    const b = holder.get();
    gates[0]?.();
    expect(await a).toBe(0);
    expect(await b).toBe(0);
    expect(pools).toHaveLength(1);
  });

  it("disposes a pool built while a reset happened and never installs it", async () => {
    const { holder, pools, gates } = setup();
    const first = holder.get();
    await holder.reset(); // a setting changed during the first creation
    const second = holder.get();
    await vi.waitFor(() => expect(gates).toHaveLength(2)); // both builds are in flight
    gates[0]?.(); // the stale build finishes
    await vi.waitFor(() => expect(pools[0]?.disposed).toBe(true));
    gates[1]?.();
    expect(await first).toBe(1); // the stale caller is handed the fresh pool
    expect(await second).toBe(1);
    expect(pools[0]?.disposed).toBe(true);
    expect(pools[1]?.disposed).toBe(false);
    expect(holder.current()).toBe(pools[1]);
  });

  it("reset disposes the installed pool and the next get builds a new one", async () => {
    const { holder, pools, gates } = setup();
    const a = holder.get();
    gates[0]?.();
    await a;
    await holder.reset();
    expect(pools[0]?.disposed).toBe(true);
    expect(holder.current()).toBeUndefined();
    const b = holder.get();
    gates[1]?.();
    expect(await b).toBe(1);
  });

  it("retries after a failed build", async () => {
    let n = 0;
    const holder = new PoolHolder<FakePool, number>(async () =>
      n++ === 0
        ? undefined
        : { pool: { id: 1, disposed: false, dispose: async () => {} }, router: 7 },
    );
    expect(await holder.get()).toBeUndefined();
    expect(await holder.get()).toBe(7);
  });

  it("dispose is terminal: a build in flight is disposed, not rebuilt", async () => {
    const { holder, pools, gates } = setup();
    const first = holder.get();
    await holder.dispose();
    gates[0]?.();
    expect(await first).toBeUndefined();
    expect(pools).toHaveLength(1);
    expect(pools[0]?.disposed).toBe(true);
    expect(holder.current()).toBeUndefined();
    expect(await holder.get()).toBeUndefined();
    expect(pools).toHaveLength(1);
  });

  it("a rejected build is not cached: the next get builds again", async () => {
    let n = 0;
    const holder = new PoolHolder<FakePool, number>(async () => {
      if (n++ === 0) throw new Error("download failed");
      return { pool: { id: 1, disposed: false, dispose: async () => {} }, router: 7 };
    });
    await expect(holder.get()).rejects.toThrow("download failed");
    expect(await holder.get()).toBe(7);
  });

  it("stop (#494): a build in flight is disposed on arrival, late callers get nothing and start nothing", async () => {
    const { holder, pools, gates } = setup();
    const early = holder.get();
    await holder.stop();
    const late = holder.get(); // a request that comes after the close
    expect(await late).toBeUndefined();
    gates[0]?.(); // the start that was in flight finishes
    expect(await early).toBeUndefined();
    expect(pools).toHaveLength(1); // no second process was started
    expect(pools[0]?.disposed).toBe(true);
    expect(holder.current()).toBeUndefined();
    expect(holder.stopped).toBe(true);
  });

  it("resume builds again after a stop", async () => {
    const { holder, pools, gates } = setup();
    await holder.stop();
    holder.resume();
    const a = holder.get();
    gates[0]?.();
    expect(await a).toBe(0);
    expect(pools).toHaveLength(1);
    expect(holder.stopped).toBe(false);
  });

  it("a reset after a stop does not bring it back", async () => {
    const { holder, pools } = setup();
    await holder.stop();
    await holder.reset();
    expect(await holder.get()).toBeUndefined();
    expect(pools).toHaveLength(0);
  });

  it("a holder that was never stopped builds on the first get (a project found at start)", async () => {
    const { holder, pools, gates } = setup();
    expect(holder.stopped).toBe(false);
    const a = holder.get();
    gates[0]?.();
    expect(await a).toBe(0);
    expect(pools).toHaveLength(1);
  });
});

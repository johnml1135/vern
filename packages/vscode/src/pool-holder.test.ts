import { describe, expect, it } from "vitest";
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
    gates[0]?.(); // the stale build finishes
    await Promise.resolve();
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
});

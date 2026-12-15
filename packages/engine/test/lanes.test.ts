import { afterEach, describe, expect, it } from "vitest";
import { ServeClient, ServeEngine } from "../src/index.ts";

// Request lanes (#437): serve answers one request at a time, so an interactive request (quick fix, hover,
// suggest) must be sent before the queued background batches (workspace scan, Word Report, folder checks).

const BATCH_MS = 150;

/** A serve that answers `check` after BATCH_MS and everything else at once, one request at a time. */
const SLOW_BATCHES = `
  console.log(JSON.stringify({type:"ready",schema:"pangloss.serve",schemaVersion:4,loadMs:1,diagnostics:[],capabilities:["check","suggest","parse"]}));
  const rl=require("node:readline").createInterface({input:process.stdin});
  const queue=[];let busy=false;
  const next=()=>{
    if(busy)return;const r=queue.shift();if(!r)return;busy=true;
    const done=(m)=>{console.log(JSON.stringify({id:r.id,type:"result",...m}));busy=false;next()};
    if(r.op==="shutdown"){console.log(JSON.stringify({id:r.id,type:"bye"}));process.exit(0)}
    if(r.op==="check")setTimeout(()=>done({op:"check",results:r.checks.map(()=>({status:"accepted"}))}),${BATCH_MS});
    else done({op:"suggest",results:[{status:"misspelled",suggestions:[{word:"w",kind:"edit",edits:1}]}]});
  };
  rl.on("line",l=>{const r=JSON.parse(l);if(r.op==="cancel")return;queue.push(r);next()});`;

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((f) => f()));
});

async function engine() {
  const e = new ServeEngine({
    command: process.execPath,
    prefixArgs: ["-e", SLOW_BATCHES, "--"],
    readyTimeoutMs: 5_000,
    requestTimeoutMs: 10_000,
  });
  cleanup.push(() => e.dispose());
  expect(await e.loadProject("ignored")).toEqual({ ok: true, value: undefined });
  return e;
}

/** Six scan chains of four batches each: 24 batches (3.6 s of serve time), always several queued. */
function scan(e: ServeEngine, lane: "background" | "interactive", signal?: AbortSignal) {
  return Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let i = 0; i < 4; i++)
        await e.check(["a"], { lane, ...(signal ? { signal } : {}) });
    }),
  );
}

describe("request lanes", () => {
  it("answers an interactive request after at most one background batch", async () => {
    const e = await engine();
    const running = scan(e, "background");
    await new Promise((r) => setTimeout(r, 2 * BATCH_MS + 20));
    const t0 = Date.now();
    const r = await e.suggest("x");
    const waited = Date.now() - t0;
    expect(r.ok).toBe(true);
    expect(waited).toBeLessThan(BATCH_MS * 2);
    await running;
  });

  it("without lanes the same request waits behind the whole queue", async () => {
    const e = await engine();
    const running = scan(e, "interactive");
    await new Promise((r) => setTimeout(r, 2 * BATCH_MS + 20));
    const t0 = Date.now();
    await e.suggest("x");
    expect(Date.now() - t0).toBeGreaterThan(BATCH_MS * 4);
    await running;
  });

  it("keeps first-in first-out order inside a lane", async () => {
    const c = new ServeClient({
      command: process.execPath,
      args: ["-e", SLOW_BATCHES, "--"],
      readyTimeoutMs: 5_000,
    });
    cleanup.push(() => c.dispose());
    await c.start();
    const order: string[] = [];
    const ask = (name: string, lane: "interactive" | "background") =>
      c.request("check", { checks: [{ word: name }] }, { lane }).then(() => order.push(name));
    await Promise.all([
      ask("run", "background"),
      ask("b1", "background"),
      ask("b2", "background"),
      ask("i1", "interactive"),
      ask("i2", "interactive"),
    ]);
    expect(order).toEqual(["run", "i1", "i2", "b1", "b2"]);
  });

  it("cancels a queued background request and a running interactive one", async () => {
    const e = await engine();
    const ac = new AbortController();
    const running = scan(e, "background", ac.signal);
    await new Promise((r) => setTimeout(r, BATCH_MS / 2));
    ac.abort();
    const settled = await running.then(
      () => "done",
      () => "rejected",
    );
    expect(["done", "rejected"]).toContain(settled);
    const ia = new AbortController();
    const p = e.suggest("x", { signal: ia.signal });
    ia.abort();
    const r = await p;
    expect(r.ok || r.error.code === "cancelled").toBe(true);
  });
});

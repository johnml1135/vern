import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ServeClient, ServeEngine } from "../src/index.ts";

// Request lanes (#437): serve answers one request at a time, so an interactive request (quick fix, hover,
// suggest) must be sent before the queued background batches (workspace scan, Word Report, folder checks).

const BATCH_MS = 150;

/** A serve that answers `check` after BATCH_MS and everything else at once, one request at a time. */
const slowBatches = (log: string) => `
  const fs=require("node:fs");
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
  rl.on("line",l=>{fs.appendFileSync(${JSON.stringify(log)},l+"\\n");const r=JSON.parse(l);if(r.op==="cancel")return;if(r.op==="check"&&r.checks[0].word==="die")setTimeout(()=>process.exit(3),100);queue.push(r);next()});`;

const cleanup: (() => Promise<void>)[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((f) => f()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A log file for the lines the stub receives. */
function wire() {
  const dir = mkdtempSync(join(tmpdir(), "vern-lanes-"));
  dirs.push(dir);
  const log = join(dir, "wire.log");
  const lines = (): Record<string, unknown>[] => {
    try {
      return readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Record<string, unknown>);
    } catch {
      return [];
    }
  };
  return { log, lines };
}

async function engine(log = wire().log) {
  const e = new ServeEngine({
    command: process.execPath,
    prefixArgs: ["-e", slowBatches(log), "--"],
    readyTimeoutMs: 5_000,
    requestTimeoutMs: 10_000,
  });
  cleanup.push(() => e.dispose());
  expect(await e.loadProject("ignored")).toEqual({ ok: true, value: undefined });
  return e;
}

/** Six scan chains of four batches each: 24 batches (3.6 s of serve time), always several queued. */
function scan(
  e: ServeEngine,
  lane: "background" | "interactive",
  signal?: AbortSignal,
  answered: () => void = () => {},
) {
  return Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let i = 0; i < 4; i++) {
        await e.check(["a"], { lane, ...(signal ? { signal } : {}) });
        answered();
      }
    }),
  );
}

/** How many scan batches are answered between asking for a suggestion and its answer: order, not time. */
async function batchesAhead(lane: "background" | "interactive") {
  const e = await engine();
  let batches = 0;
  const running = scan(e, lane, undefined, () => batches++);
  await new Promise((r) => setTimeout(r, 2 * BATCH_MS + 20));
  const before = batches;
  expect(before).toBeLessThan(20);
  const r = await e.suggest("x");
  const ahead = batches - before;
  expect(r.ok).toBe(true);
  await running;
  return ahead;
}

describe("request lanes", () => {
  it("answers an interactive request after at most one background batch", async () => {
    expect(await batchesAhead("background")).toBeLessThanOrEqual(1);
  });

  it("without lanes the same request waits behind the whole queue", async () => {
    expect(await batchesAhead("interactive")).toBeGreaterThanOrEqual(4);
  });

  it("keeps first-in first-out order inside a lane", async () => {
    const { log } = wire();
    const c = new ServeClient({
      command: process.execPath,
      args: ["-e", slowBatches(log), "--"],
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

  /** A client on the stub and the lines it has received. */
  async function client() {
    const w = wire();
    const c = new ServeClient({
      command: process.execPath,
      args: ["-e", slowBatches(w.log), "--"],
      readyTimeoutMs: 5_000,
      requestTimeoutMs: 10_000,
      disposeGraceMs: 2_000,
    });
    cleanup.push(() => c.dispose());
    await c.start();
    return { c, lines: w.lines };
  }
  const waitFor = async (ok: () => boolean) => {
    const until = Date.now() + 5_000;
    while (!ok()) {
      if (Date.now() > until) throw new Error("condition not reached");
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  it("never sends a queued request that was aborted, in either lane, and cancels the one running", async () => {
    const { c, lines } = await client();
    const ids = (op: string) => lines().filter((l) => l.op === op);
    const running = c.request("check", { checks: [{ word: "run" }] }, { lane: "background" });
    await waitFor(() => ids("check").length === 1);
    const runningId = ids("check")[0]?.id;
    const ab = new AbortController();
    const ai = new AbortController();
    const qb = c.request(
      "check",
      { checks: [{ word: "qb" }] },
      { lane: "background", signal: ab.signal },
    );
    const qi = c.request(
      "check",
      { checks: [{ word: "qi" }] },
      { lane: "interactive", signal: ai.signal },
    );
    const kept = c.request("check", { checks: [{ word: "kept" }] }, { lane: "background" });
    ab.abort();
    ai.abort();
    await expect(qb).rejects.toMatchObject({ code: "cancelled" });
    await expect(qi).rejects.toMatchObject({ code: "cancelled" });
    // A queued request has nothing in serve to cancel: no `cancel` line, and it is not sent later.
    expect(ids("cancel")).toEqual([]);
    await running;
    await kept;
    const words = (lines().filter((l) => l.op === "check") as { checks: { word: string }[] }[]).map(
      (l) => l.checks[0]?.word,
    );
    expect(words).toEqual(["run", "kept"]);
    expect(ids("cancel")).toEqual([]);
    // The one running is cancelled in serve: one `cancel` naming it (the stub ignores it, so it ends by its own delay).
    const ac = new AbortController();
    const live = c.request(
      "check",
      { checks: [{ word: "live" }] },
      { lane: "interactive", signal: ac.signal },
    );
    await waitFor(() => ids("check").length === 3);
    ac.abort();
    await waitFor(() => ids("cancel").length === 1);
    expect(ids("cancel")[0]?.target).toBe(ids("check")[2]?.id);
    expect(runningId).toBe(ids("check")[0]?.id);
    await live;
  });

  it("settles every request once with an error when serve dies with jobs in both lanes", async () => {
    const { c, lines } = await client();
    const settled: string[] = [];
    const track = (name: string, p: Promise<unknown>) =>
      p.then(
        () => settled.push(`${name}:ok`),
        (e: unknown) => settled.push(`${name}:${(e as { code?: string }).code}`),
      );
    const all = [
      track("run", c.request("check", { checks: [{ word: "die" }] }, { lane: "background" })),
      track("b1", c.request("check", { checks: [{ word: "b1" }] }, { lane: "background" })),
      track("i1", c.request("check", { checks: [{ word: "i1" }] }, { lane: "interactive" })),
      track("b2", c.request("check", { checks: [{ word: "b2" }] }, { lane: "background" })),
    ];
    await waitFor(() => lines().filter((l) => l.op === "check").length === 1);
    await Promise.all(all);
    expect(settled.sort()).toEqual(["b1:exited", "b2:exited", "i1:exited", "run:exited"]);
    // Nothing is sent again: only the first check ever reached the wire.
    expect(lines().filter((l) => l.op === "check").length).toBe(1);
  });

  it("settles every request once with an error when disposed with jobs in both lanes", async () => {
    const { c, lines } = await client();
    const settled: string[] = [];
    const track = (name: string, p: Promise<unknown>) =>
      p.then(
        () => settled.push(`${name}:ok`),
        (e: unknown) => settled.push(`${name}:${(e as { code?: string }).code}`),
      );
    const all = [
      track("run", c.request("check", { checks: [{ word: "run" }] }, { lane: "background" })),
      track("b1", c.request("check", { checks: [{ word: "b1" }] }, { lane: "background" })),
      track("i1", c.request("check", { checks: [{ word: "i1" }] }, { lane: "interactive" })),
    ];
    await waitFor(() => lines().filter((l) => l.op === "check").length === 1);
    await c.dispose();
    await Promise.all(all);
    // The queued ones fail as disposed; the one running was cancelled and answered by serve (or failed): once each.
    expect(settled).toHaveLength(3);
    expect(settled.filter((s) => s.startsWith("b1:") || s.startsWith("i1:")).sort()).toEqual([
      "b1:disposed",
      "i1:disposed",
    ]);
    expect(lines().filter((l) => l.op === "check").length).toBe(1);
  });
});

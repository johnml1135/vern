import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ServeClient, ServeEngine, ServeError } from "../src/index.ts";
import { findWordforms, type Lexicon, searchFiles } from "../src/search/index.ts";
import { mapSegment } from "../src/segment.ts";
import { MAX_REQUEST_LINE_BYTES } from "../src/serve-client.ts";

// Cancel (PanGloss #1002, serve-protocol.md "Bounds and cancel"). cancel.wire.jsonl was recorded from
// pangloss v0.39.32 (scripts/record-wire.mjs) on a copy of an MIT conformance witness (O41); FakePangloss is held to it here and the
// live test replays it against the binary.
const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const basic = fileURLToPath(new URL("./fixtures/basic.transcript.jsonl", import.meta.url));
const wirePath = fileURLToPath(new URL("./fixtures/cancel.wire.jsonl", import.meta.url));

interface Exchange {
  scenario: string;
  send: Record<string, unknown>[];
  recv: Record<string, unknown>[];
}
const readWire = (): Exchange[] =>
  readFileSync(wirePath, "utf8")
    .split("\n")
    .filter(Boolean)
    .slice(1)
    .map((l) => JSON.parse(l) as Exchange);

/** The replies carry the grammar's identity, which a fake does not have; everything else is compared (a screen's counters depend on the grammar's tables). */
const withoutIdentity = (m: Record<string, unknown>) => {
  const { grammarId: _g, configHash: _c, screen: _s, ...rest } = m;
  // FakePangloss leaves a word's `lang` out (fake-segment.ts); the rest of the word is compared.
  if (Array.isArray(rest.words)) {
    rest.words = rest.words.map(({ lang: _l, ...w }: Record<string, unknown>) => w);
  }
  return rest;
};

const READY =
  'console.log(JSON.stringify({type:"ready",schema:"pangloss.serve",schemaVersion:4,loadMs:1,diagnostics:[],capabilities:["parse","segment","screen","cancel"]}))';

/**
 * A server that holds every request until a `cancel` names it, then answers it as serve does
 * (`stopReason: "cancelled"`) and writes each line it received to `log`.
 */
const holder = (log: string) => `${READY};
  const fs=require("node:fs");const held=new Map();
  require("node:readline").createInterface({input:process.stdin}).on("line",l=>{
    fs.appendFileSync(${JSON.stringify(log)},l+"\\n");
    const r=JSON.parse(l);
    if(r.op==="shutdown"){console.log(JSON.stringify({id:r.id,type:"bye"}));process.exit(0)}
    if(r.op==="cancel"){
      console.log(JSON.stringify({id:r.id,type:"result",op:"cancel",target:r.target,state:"running"}));
      const h=held.get(r.target);held.delete(r.target);
      if(h)console.log(JSON.stringify(h.op==="segment"
        ?{id:h.id,type:"result",op:"segment",mode:h.mode,words:[],stopReason:"cancelled"}
        :h.op==="screen"
        ?{id:h.id,type:"result",op:"screen",build:{status:"built"},counts:{yes:0,no:0,undecided:0},rows:[],queries:{q:{status:"followed",members:[]}},queriesRefused:0,wholeCorpus:false,stopReason:"cancelled"}
        :{id:h.id,type:"result",op:"parse",status:"CANCELLED",stopReason:"cancelled",result:"",exitCode:0,workSteps:0,guessed:false}));
      return}
    held.set(r.id,r)})`;

const sent = (log: string): Record<string, unknown>[] =>
  readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);

const cleanup: (() => Promise<void>)[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((f) => f()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Waits until the server has logged `n` lines, so a test acts on what reached the wire, not on a guess. */
async function sentCount(log: string, n: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!existsSync(log) || sent(log).length < n) {
    if (Date.now() > deadline) throw new Error(`the server logged fewer than ${n} lines`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

function held() {
  const dir = mkdtempSync(join(tmpdir(), "vern-cancel-"));
  dirs.push(dir);
  const log = join(dir, "wire.log");
  const args = ["-e", holder(log)];
  return { log, args };
}
async function heldClient() {
  const { log, args } = held();
  const c = new ServeClient({
    command: process.execPath,
    args,
    readyTimeoutMs: 5_000,
    requestTimeoutMs: 5_000,
  });
  cleanup.push(() => c.dispose());
  await c.start();
  return { c, log };
}
async function heldEngine() {
  const { log, args } = held();
  const e = new ServeEngine({
    command: process.execPath,
    prefixArgs: [...args, "--"],
    readyTimeoutMs: 5_000,
    requestTimeoutMs: 5_000,
  });
  cleanup.push(() => e.dispose());
  expect(await e.loadProject("ignored")).toEqual({ ok: true, value: undefined });
  return { e, log };
}

describe("FakePangloss against the recorded cancel exchanges", () => {
  it("answers each exchange as the real binary did", async () => {
    const child = (await import("node:child_process")).spawn(process.execPath, [fake, basic], {
      stdio: ["pipe", "pipe", "ignore"],
    });
    cleanup.push(async () => void child.kill());
    const lines: string[] = [];
    const waiters: (() => void)[] = [];
    (await import("node:readline")).createInterface({ input: child.stdout }).on("line", (l) => {
      lines.push(l);
      waiters.shift()?.();
    });
    const next = async (): Promise<Record<string, unknown>> => {
      while (lines.length === 0) await new Promise<void>((r) => waiters.push(r));
      return JSON.parse(lines.shift() as string) as Record<string, unknown>;
    };
    await next(); // ready
    for (const ex of readWire()) {
      for (const m of ex.send) child.stdin.write(`${JSON.stringify(m)}\n`);
      const got: Record<string, unknown>[] = [];
      for (let i = 0; i < ex.recv.length; i++) got.push(withoutIdentity(await next()));
      // A bad cancel is refused with the server's own wording; the fake keeps to the code.
      expect(
        got.map((g) => (g.type === "error" ? g.code : g)),
        ex.scenario,
      ).toEqual(
        ex.recv.map((r) => withoutIdentity(r)).map((r) => (r.type === "error" ? r.code : r)),
      );
    }
  });
});

describe("ServeClient cancel", () => {
  it("sends cancel for the request in flight when the signal aborts, and returns serve's cancelled reply", async () => {
    const { c, log } = await heldClient();
    const ctl = new AbortController();
    const p = c.request("segment", { mode: "words", text: "kata" }, { signal: ctl.signal });
    await sentCount(log, 1);
    ctl.abort();
    await expect(p).resolves.toMatchObject({ id: "1", stopReason: "cancelled", words: [] });
    expect(sent(log)).toEqual([
      { id: "1", op: "segment", mode: "words", text: "kata" },
      { id: "c1", op: "cancel", target: "1" },
    ]);
    // The cancel's own reply is not mistaken for a job's: the next request is answered.
    const ctl2 = new AbortController();
    const p2 = c.request("parse", { word: "x" }, { signal: ctl2.signal });
    await sentCount(log, 3);
    ctl2.abort();
    await expect(p2).resolves.toMatchObject({ id: "2", status: "CANCELLED" });
  });

  it("drops a queued request on abort without sending anything for it", async () => {
    const { c, log } = await heldClient();
    const first = c.request("segment", { mode: "words", text: "a" });
    const ctl = new AbortController();
    const queued = c.request("segment", { mode: "words", text: "b" }, { signal: ctl.signal });
    ctl.abort();
    await expect(queued).rejects.toMatchObject({ code: "cancelled" });
    await sentCount(log, 1);
    expect(sent(log).map((m) => m.op)).toEqual(["segment"]);
    first.catch(() => {});
  });

  it("refuses an already aborted signal at once", async () => {
    const { c } = await heldClient();
    const ctl = new AbortController();
    ctl.abort();
    await expect(c.request("parse", { word: "x" }, { signal: ctl.signal })).rejects.toMatchObject({
      code: "cancelled",
    });
  });
});

describe("ServeClient dispose", () => {
  it("cancels the request in flight and returns once serve answers it", async () => {
    const { c, log } = await heldClient();
    const p = c.request("parse", { word: "x" });
    await sentCount(log, 1);
    await c.dispose();
    await expect(p).resolves.toMatchObject({ id: "1", stopReason: "cancelled" });
    expect(sent(log).map((m) => m.op)).toEqual(["parse", "cancel", "shutdown"]);
  });

  it("kills a server that will not answer, after the grace period, and says so", async () => {
    const lines: string[] = [];
    const log = join(mkdtempSync(join(tmpdir(), "vern-stuck-")), "wire.log");
    dirs.push(join(log, ".."));
    const c = new ServeClient({
      command: process.execPath,
      // Reads and logs every line but never answers one, and ignores shutdown.
      args: [
        "-e",
        `${READY};const fs=require("node:fs");
        require("node:readline").createInterface({input:process.stdin}).on("line",l=>fs.appendFileSync(${JSON.stringify(log)},l+"\\n"));
        setInterval(()=>{},1000)`,
      ],
      readyTimeoutMs: 5_000,
      requestTimeoutMs: 60_000,
      disposeGraceMs: 200,
      onLog: (l) => lines.push(l),
    });
    await c.start();
    const p = c.request("parse", { word: "x" }).catch((e: unknown) => e);
    await sentCount(log, 1);
    await c.dispose();
    expect(((await p) as ServeError).code).toBe("exited");
    expect(c.alive).toBe(false);
    expect(lines.some((l) => l.includes("did not answer a cancel"))).toBe(true);
  });

  it("force-kills a server that ignores SIGTERM and shutdown, so dispose cannot hang", async () => {
    const c = new ServeClient({
      command: process.execPath,
      args: [
        "-e",
        `${READY};process.on("SIGTERM",()=>{});process.stdin.resume();setInterval(()=>{},1000)`,
      ],
      readyTimeoutMs: 5_000,
      requestTimeoutMs: 60_000,
    });
    await c.start();
    await c.dispose();
    expect(c.alive).toBe(false);
  }, 15_000);
});

describe("envelope bounds", () => {
  it("does not send a request line over serve's limit, and says why", async () => {
    const { c, log } = await heldClient();
    const err = await c
      .request("segment", { mode: "words", text: "x".repeat(MAX_REQUEST_LINE_BYTES) })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServeError);
    expect(err).toMatchObject({ code: "request_too_large" });
    expect(c.alive).toBe(true);
    // A later request is the first line the server logs: the refused one never reached it.
    void c.request("parse", { word: "x" }).catch(() => {});
    await sentCount(log, 1);
    expect(sent(log)).toEqual([{ id: "2", op: "parse", word: "x" }]);
  });

  it("fails the request in flight on an error with a null id (serve discarded the line)", async () => {
    const c = new ServeClient({
      command: process.execPath,
      args: [
        "-e",
        `${READY};require("node:readline").createInterface({input:process.stdin}).on("line",l=>{
          const r=JSON.parse(l);if(r.op==="shutdown")process.exit(0);
          console.log(JSON.stringify({id:null,type:"error",code:"request_too_large",message:"line too big"}))})`,
      ],
      readyTimeoutMs: 5_000,
      requestTimeoutMs: 2_000,
    });
    cleanup.push(() => c.dispose());
    await c.start();
    await expect(c.request("parse", { word: "x" })).rejects.toMatchObject({
      code: "request_too_large",
    });
  });

  it("FakePangloss refuses a line over the limit with a null id", async () => {
    // Bypass the client guard: this is what serve does with a line that got through.
    const child = (await import("node:child_process")).spawn(process.execPath, [fake, basic], {
      stdio: ["pipe", "pipe", "ignore"],
    });
    cleanup.push(async () => void child.kill());
    const first = await new Promise<string[]>((resolve) => {
      const out: string[] = [];
      child.stdout.on("data", (d: Buffer) => {
        out.push(...d.toString().split("\n").filter(Boolean));
        if (out.length >= 2) resolve(out);
      });
      child.stdin.write(`${"x".repeat(MAX_REQUEST_LINE_BYTES + 1)}\n`);
    });
    expect(JSON.parse(first[1] as string)).toMatchObject({
      id: null,
      type: "error",
      code: "request_too_large",
    });
  });
});

describe("a stopped segment is not a partial answer", () => {
  it("maps stopReason to an error with that code", () => {
    const reply = {
      id: "1",
      type: "result" as const,
      mode: "words",
      words: [],
      stopReason: "deadline",
    };
    expect(mapSegment("words", reply)).toMatchObject({ ok: false, error: { code: "deadline" } });
    expect(mapSegment("words", { ...reply, stopReason: "cancelled" })).toMatchObject({
      ok: false,
      error: { code: "cancelled" },
    });
  });
});

describe("ServeEngine and search with an abort signal", () => {
  it("segment returns the error code cancelled after the abort", async () => {
    const { e, log } = await heldEngine();
    const ctl = new AbortController();
    const p = e.segment({ mode: "words", text: "kata" }, { signal: ctl.signal });
    await sentCount(log, 1);
    ctl.abort();
    await expect(p).resolves.toMatchObject({ ok: false, error: { code: "cancelled" } });
    expect(sent(log).map((m) => m.op)).toEqual(["segment", "cancel"]);
  });

  it("screen sends cancel for the request in flight and returns the error code cancelled, not the rows reached", async () => {
    const { e, log } = await heldEngine();
    const ctl = new AbortController();
    const p = e.screen([{ kind: "root", id: "r1" }], ["kata", "kita"], { signal: ctl.signal });
    await sentCount(log, 1);
    ctl.abort();
    await expect(p).resolves.toMatchObject({ ok: false, error: { code: "cancelled" } });
    expect(sent(log).map((m) => m.op)).toEqual(["screen", "cancel"]);
    expect(sent(log)[1]).toMatchObject({ op: "cancel", target: "1" });
  });

  it("analyze returns the error code cancelled after the abort", async () => {
    const { e, log } = await heldEngine();
    const ctl = new AbortController();
    const p = e.analyze("membaca", { detail: "light", signal: ctl.signal });
    await sentCount(log, 1);
    ctl.abort();
    await expect(p).resolves.toMatchObject({ ok: false, error: { code: "cancelled" } });
    expect(sent(log).map((m) => m.op)).toEqual(["parse", "cancel"]);
  });

  it("an aborted workspace search sends cancel for the segment in flight and resolves as cancelled", async () => {
    const { e, log } = await heldEngine();
    const ctl = new AbortController();
    const files = [{ path: "a.txt", text: "aa bb" }];
    const lexicon: Lexicon = {
      msasByGloss: () => [],
      stemMsasByCategory: () => [],
      classToken: () => undefined,
      entryOfForm: () => undefined,
    };
    const refuses = {
      state: e.state,
      analyze: e.analyze.bind(e),
      readings: e.readings.bind(e),
      segment: e.segment.bind(e),
      screen: async () => {
        throw new Error("a cancelled search must not screen");
      },
    };
    const search = searchFiles(
      { engine: refuses, lexicon },
      {
        version: "motif.query.v2",
        from: "wordforms",
        where: { morph: "entry:22821834-bee9-4902-a6bc-8507ab88dfc4" },
      },
      files,
      { signal: ctl.signal },
    );
    await sentCount(log, 1);
    ctl.abort();
    const r = await search;
    expect(r).toEqual({ ok: false, error: { code: "cancelled", message: "search cancelled" } });
    expect(sent(log).map((m) => m.op)).toEqual(["segment", "cancel"]);
    // Aborted before any request: nothing is sent and no file is reported as failed.
    const found = await findWordforms(files, { segmenter: e, signal: ctl.signal });
    expect(found.errors).toEqual([]);
    expect(sent(log)).toHaveLength(2);
  });
});

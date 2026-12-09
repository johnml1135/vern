import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ServeClient, ServeError } from "../src/index.ts";

const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const fixture = (name: string) =>
  fileURLToPath(new URL(`./fixtures/${name}.transcript.jsonl`, import.meta.url));

const READY =
  'console.log(JSON.stringify({type:"ready",schema:"pangloss.serve",schemaVersion:4,loadMs:1,diagnostics:[]}))';

const clients: ServeClient[] = [];
function client(name: string): ServeClient {
  const c = new ServeClient({
    command: process.execPath,
    args: [fake, fixture(name)],
    readyTimeoutMs: 10_000,
    requestTimeoutMs: 5_000,
  });
  clients.push(c);
  return c;
}
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.dispose()));
});

describe("ServeClient against FakePangloss", () => {
  it("waits for ready", async () => {
    const c = client("basic");
    const ready = await c.start();
    expect(ready).toMatchObject({ type: "ready", schemaVersion: 4, diagnostics: [] });
  });

  it("returns the recorded result with the request id", async () => {
    const c = client("basic");
    await c.start();
    const r = await c.request("parse", { word: "bakhanhun" });
    expect(r).toMatchObject({
      id: "1",
      type: "result",
      exitCode: 0,
      result: "bakhanhun\tba-khan-hun\n",
    });
  });

  it("matches on canonical params and keeps ids unique and ordered", async () => {
    const c = client("basic");
    await c.start();
    const [a, b] = await Promise.all([
      c.request("parse", { traceDetails: true, word: "xyz" }),
      c.request("parse", { word: "bakhanhun" }),
    ]);
    expect(a.id).toBe("1");
    expect(b.id).toBe("2");
    expect(a.workSteps).toBe(3);
  });

  it("rejects an error response with its code", async () => {
    const c = client("basic");
    await c.start();
    await expect(c.request("parse", { word: "" })).rejects.toMatchObject({
      name: "ServeError",
      code: "bad_request",
    });
  });

  it("reports a request the transcript does not cover", async () => {
    const c = client("basic");
    await c.start();
    await expect(c.request("parse", { word: "nope" })).rejects.toMatchObject({
      code: "no_transcript_match",
    });
  });

  it("rejects start() on a fatal line", async () => {
    const c = client("fatal");
    await expect(c.start()).rejects.toMatchObject({ code: "grammar_load_failed" });
  });

  it("refuses a server with another schema version", async () => {
    const c = client("old-schema");
    await expect(c.start()).rejects.toMatchObject({ code: "schema_mismatch" });
  });

  it("rejects pending requests when the server dies", async () => {
    const c = new ServeClient({
      command: process.execPath,
      args: [
        "-e",
        'console.log(JSON.stringify({type:"ready",schema:"pangloss.serve",schemaVersion:4,loadMs:1,diagnostics:[]}));setTimeout(()=>process.exit(3),100)',
      ],
      readyTimeoutMs: 5_000,
    });
    clients.push(c);
    await c.start();
    const err = await c.request("parse", { word: "x" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServeError);
    expect((err as ServeError).code).toBe("exited");
  });

  it("fails every pending request with a typed error when the server crashes, then restarts", async () => {
    const c = client("crash");
    await c.start();
    await expect(c.request("parse", { word: "ok1" })).resolves.toMatchObject({ status: "ok" });
    const [boom, queued] = await Promise.all([
      c.request("parse", { word: "boom" }).catch((e: unknown) => e),
      c.request("parse", { word: "after" }).catch((e: unknown) => e),
    ]);
    for (const e of [boom, queued]) {
      expect(e).toBeInstanceOf(ServeError);
      expect((e as ServeError).code).toBe("exited");
    }
    expect(c.alive).toBe(false);
    await expect(c.request("parse", { word: "after" })).rejects.toMatchObject({ code: "exited" });
    // A restart is a fresh process with a fresh transcript.
    await c.start();
    await expect(c.request("parse", { word: "ok1" })).resolves.toMatchObject({ status: "ok" });
  });

  it("includes the server's last stderr lines in the exit error", async () => {
    const c = new ServeClient({
      command: process.execPath,
      args: ["-e", 'console.error("could not open project");process.exit(1)'],
      readyTimeoutMs: 5_000,
    });
    clients.push(c);
    await expect(c.start()).rejects.toMatchObject({
      code: "exited",
      message: expect.stringContaining("could not open project"),
    });
  });

  it("times out a stuck request, fails the rest and allows a restart", async () => {
    const c = new ServeClient({
      command: process.execPath,
      args: ["-e", `${READY};process.stdin.resume()`],
      readyTimeoutMs: 5_000,
      requestTimeoutMs: 150,
    });
    clients.push(c);
    await c.start();
    const [a, b] = await Promise.all([
      c.request("parse", { word: "a" }).catch((e: unknown) => e),
      c.request("parse", { word: "b" }).catch((e: unknown) => e),
    ]);
    expect((a as ServeError).code).toBe("request_timeout");
    expect((b as ServeError).code).toBe("exited");
    expect(c.alive).toBe(false);
    await c.start();
    expect(c.alive).toBe(true);
  });

  it("times out when ready never comes", async () => {
    const c = new ServeClient({
      command: process.execPath,
      args: ["-e", "setTimeout(()=>{},60000)"],
      readyTimeoutMs: 150,
    });
    clients.push(c);
    await expect(c.start()).rejects.toMatchObject({ code: "ready_timeout" });
  });

  it("reports a missing binary", async () => {
    const c = new ServeClient({ command: "/nonexistent/pangloss", args: [] });
    clients.push(c);
    await expect(c.start()).rejects.toMatchObject({ code: "spawn_failed" });
  });

  // PanGloss #896: serve drops queued requests when stdin reaches EOF. This server does the same.
  const EOF_DROPPER = `${READY};
    const rl=require("node:readline").createInterface({input:process.stdin});
    const q=[];rl.on("line",l=>q.push(JSON.parse(l)));
    rl.on("close",()=>process.exit(0));
    setInterval(()=>{const r=q.shift();if(r&&r.op!=="shutdown")console.log(JSON.stringify({id:r.id,type:"result",status:"ok",result:r.word+"\\t-\\n"}))},200)`;

  it("keeps stdin open until every reply is in", async () => {
    const c = new ServeClient({
      command: process.execPath,
      args: ["-e", EOF_DROPPER],
      readyTimeoutMs: 5_000,
    });
    clients.push(c);
    await c.start();
    const replies = await Promise.all(["a", "b", "c"].map((w) => c.request("parse", { word: w })));
    expect(replies.map((r) => r.result)).toEqual(["a\t-\n", "b\t-\n", "c\t-\n"]);
  });

  it("sends one request at a time", async () => {
    const c = new ServeClient({
      command: process.execPath,
      args: [
        "-e",
        `${READY};let n=0,max=0;
        require("node:readline").createInterface({input:process.stdin}).on("line",l=>{
          const r=JSON.parse(l);if(r.op==="shutdown")process.exit(0);
          n++;max=Math.max(max,n);
          setTimeout(()=>{n--;console.log(JSON.stringify({id:r.id,type:"result",result:String(max)}))},50)})`,
      ],
      readyTimeoutMs: 5_000,
    });
    clients.push(c);
    await c.start();
    const replies = await Promise.all(["a", "b", "c"].map((w) => c.request("parse", { word: w })));
    expect(replies.map((r) => r.result)).toEqual(["1", "1", "1"]);
  });

  it("dispose waits for the request in flight and rejects queued ones", async () => {
    const c = new ServeClient({
      command: process.execPath,
      args: ["-e", EOF_DROPPER],
      readyTimeoutMs: 5_000,
    });
    clients.push(c);
    await c.start();
    const first = c.request("parse", { word: "a" });
    const second = c.request("parse", { word: "b" }).catch((e: unknown) => e);
    await c.dispose();
    await expect(first).resolves.toMatchObject({ result: "a\t-\n" });
    expect(((await second) as ServeError).code).toBe("disposed");
    await c.dispose();
  });

  it("rejects requests before start", async () => {
    const c = client("basic");
    await expect(c.request("parse", { word: "x" })).rejects.toMatchObject({ code: "not_started" });
  });
});

describe("ServeClient request guards", () => {
  it("lets every field PanGloss documents pass, and never walks a costTable", async () => {
    const c = client("basic");
    await c.start();
    const sent = async (op: string, params: Record<string, unknown>) =>
      ((await c.request(op, params).catch((e: unknown) => e)) as { code?: string }).code;
    const costTable = { schema: "x", id: "", name: "", sub: { id: "" } };
    expect(await sent("suggest", { word: "a", costTable })).not.toBe("bad_request");
    expect(
      await sent("screen", {
        words: ["a"],
        queries: [{ name: "q", objects: [{ kind: "root", id: "x", mayBeAbsent: true }] }],
      }),
    ).not.toBe("bad_request");
    expect(
      await sent("check", {
        languages: ["a"],
        checks: [
          { word: "a", detectedLanguage: "a", languages: ["a"] },
          { runs: [{ text: "a", language: "a" }] },
        ],
      }),
    ).not.toBe("bad_request");
  });

  it("never sends an unknown parse field or an empty op; matches on code", async () => {
    const c = client("basic");
    await c.start();
    await expect(c.request("parse", { word: "x", bogus: 1 })).rejects.toMatchObject({
      code: "bad_request",
    });
    await expect(c.request("")).rejects.toMatchObject({ code: "bad_request" });
    // PanGloss #931/#944: no empty id and no unknown field, nested ones included.
    const queries = (objects: unknown[]) => [{ name: "q", objects }];
    for (const [op, params] of [
      ["screen", { words: ["a"], queries: queries([{ kind: "root", id: "" }]) }],
      ["screen", { words: ["a"], queries: queries([{ kind: "root", id: "x", extra: 1 }]) }],
      ["screen", { words: ["a"], queries: [{ name: "", objects: [] }] }],
      ["screen", { words: ["a"], queries: [{ name: "q", objects: [], extra: 1 }] }],
      ["check", { checks: [{ word: "a", extra: 1 }] }],
    ] as const) {
      await expect(c.request(op, params)).rejects.toMatchObject({ code: "bad_request" });
    }
    // The queue is intact: ids stay non-empty and the next request goes out.
    await expect(c.request("parse", { word: "bakhanhun" })).resolves.toMatchObject({ id: "1" });
  });
});

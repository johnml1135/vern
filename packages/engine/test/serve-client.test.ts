import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ServeClient, ServeError } from "../src/index.ts";

const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const fixture = (name: string) =>
  fileURLToPath(new URL(`./fixtures/${name}.transcript.jsonl`, import.meta.url));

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
  await Promise.all(clients.splice(0).map((c) => c.close()));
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

  it("rejects requests before start", async () => {
    const c = client("basic");
    await expect(c.request("parse", { word: "x" })).rejects.toMatchObject({ code: "not_started" });
  });
});

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ServeEngine } from "../src/index.ts";
import { queryRequestEnd } from "../src/query-words.ts";

// The `queryWords` op (PanGloss v0.57.0, serve-protocol.md) as ServeEngine sends and reads it.
const QUERY = { version: "motif.query.v2", from: "wordforms", where: { morph: "go" } } as const;

const ready = (capabilities: string[]) =>
  `console.log(JSON.stringify({type:"ready",schema:"pangloss.serve",schemaVersion:4,loadMs:1,diagnostics:[],capabilities:${JSON.stringify(capabilities)}}))`;

/**
 * A server that logs each line and answers `queryWords` with `reply(request, rows)`, `rows` being one `used` row per
 * word with two analyses, the second matched. `reply` may hold the request until a `cancel` names it (return null).
 */
const server = (
  log: string,
  reply: string,
  capabilities = ["parse", "segment", "queryWords", "cancel"],
) => `${ready(capabilities)};
  const fs=require("node:fs");const held=new Map();let calls=0;
  const morph=(n)=>({form:"f"+n,msa:"m"+n,inflType:null,guessedString:null});
  const rows=(r)=>r.words.map((wordform,index)=>({index,wordform,answer:"used",form:"written",
    analyses:[{morphs:[morph(1)]},{morphs:[morph(2),{form:"f3",msa:null,inflType:"i",suppliedEntry:"s",guessedString:null}]}],matched:[1]}));
  const send=(r,o)=>console.log(JSON.stringify({id:r.id,type:"result",op:"queryWords",grammarId:"g",configHash:"c",inputsStamp:"s",
    queryStatus:{state:"followed",members:[{token:"go",kind:"gloss",status:"followed",entries:2,msas:3,suppliedEntries:0}]},
    counts:{used:0,notUsed:0,undecided:0,ignored:0},cacheStats:{},...o}));
  require("node:readline").createInterface({input:process.stdin}).on("line",l=>{
    fs.appendFileSync(${JSON.stringify(log)},l+"\\n");
    const r=JSON.parse(l);
    if(r.op==="shutdown"){console.log(JSON.stringify({id:r.id,type:"bye"}));process.exit(0)}
    if(r.op==="cancel"){
      console.log(JSON.stringify({id:r.id,type:"result",op:"cancel",target:r.target,state:"running"}));
      const h=held.get(r.target);held.delete(r.target);
      if(h)send(h,{rows:rows(h).slice(0,1),stopReason:"cancelled"});
      return}
    calls++;
    const out=(${reply})(r,rows(r),calls);
    if(out)send(r,out);else held.set(r.id,r)})`;

const cleanup: (() => Promise<void>)[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((f) => f()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const sent = (log: string): Record<string, unknown>[] =>
  existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Record<string, unknown>)
    : [];

async function engine(reply: string, capabilities?: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "vern-qw-"));
  dirs.push(dir);
  const log = join(dir, "in.jsonl");
  const e = new ServeEngine({
    command: process.execPath,
    prefixArgs: ["-e", server(log, reply, capabilities), "--"],
  });
  cleanup.push(() => e.dispose());
  const loaded = await e.loadProject("ignored");
  if (!loaded.ok) throw new Error(loaded.error.message);
  return { e, log };
}

describe("ServeEngine.queryWords", () => {
  it("asks written-then-lower, ignoring other scripts, with analyses, and with no word deadline", async () => {
    const { e, log } = await engine("(r,rows)=>({rows})");
    const r = await e.queryWords(QUERY, ["aa", "bb"]);
    expect(sent(log)[0]).toEqual({
      id: "1",
      op: "queryWords",
      query: QUERY,
      words: ["aa", "bb"],
      casePolicy: "written-then-lower",
      scriptFilter: true,
      includeAnalyses: true,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.cancelled).toBe(false);
    expect(r.value.members).toEqual([
      { token: "go", kind: "gloss", status: "followed", entries: 2, msas: 3, suppliedEntries: 0 },
    ]);
    // Only the matched reading's ids are kept, empty where PanGloss has none.
    expect(r.value.rows[0]).toEqual({
      wordform: "aa",
      answer: "used",
      form: "written",
      readings: [
        [
          { form: "f2", msa: "m2" },
          { form: "f3", msa: "", inflType: "i", suppliedEntry: "s" },
        ],
      ],
    });
  });

  it.each(["deadline", "work_limit"])("sends the words left again after a %s stop", async (why) => {
    const { e, log } = await engine(
      `(r,rows)=>rows.length>1?{rows:rows.slice(0,1),stopReason:"${why}"}:{rows}`,
    );
    const r = await e.queryWords(QUERY, ["aa", "bb", "cc"]);
    expect(sent(log).map((m) => m.words)).toEqual([["aa", "bb", "cc"], ["bb", "cc"], ["cc"]]);
    expect(r.ok && r.value.rows.map((x) => x.wordform)).toEqual(["aa", "bb", "cc"]);
  });

  it("is an error, not a loop, when a stop settles no word", async () => {
    const { e, log } = await engine(`()=>({rows:[],stopReason:"deadline"})`);
    const r = await e.queryWords(QUERY, ["aa"]);
    expect(r).toMatchObject({ ok: false, error: { code: "deadline" } });
    expect(sent(log).filter((m) => m.op === "queryWords")).toHaveLength(1);
  });

  it("is an error when rows are missing and nothing says why", async () => {
    const { e } = await engine("(r,rows)=>({rows:rows.slice(0,1)})");
    expect(await e.queryWords(QUERY, ["aa", "bb"])).toMatchObject({
      ok: false,
      error: { code: "bad_reply" },
    });
  });

  it("on a cancel sends cancel and answers with the words already settled", async () => {
    const { e, log } = await engine("()=>null");
    const ctl = new AbortController();
    const p = e.queryWords(QUERY, ["aa", "bb"], { signal: ctl.signal });
    while (sent(log).length < 1) await new Promise((r) => setTimeout(r, 5));
    ctl.abort();
    const r = await p;
    expect(r.ok && r.value.cancelled).toBe(true);
    expect(r.ok && r.value.rows.map((x) => x.wordform)).toEqual(["aa"]);
    expect(sent(log).map((m) => m.op)).toEqual(["queryWords", "cancel"]);
  });

  it("sends nothing after an abort, and says it was cancelled", async () => {
    const { e, log } = await engine("(r,rows)=>({rows})");
    const ctl = new AbortController();
    ctl.abort();
    expect(await e.queryWords(QUERY, ["aa"], { signal: ctl.signal })).toEqual({
      ok: true,
      value: { rows: [], members: [], cancelled: true },
    });
    expect(sent(log)).toHaveLength(0);
  });

  it("refuses a wordform with whitespace, sending nothing", async () => {
    const { e, log } = await engine("(r,rows)=>({rows})");
    expect(await e.queryWords(QUERY, ["aa", "b b"])).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
    expect(sent(log)).toHaveLength(0);
  });

  it("is unsupported_op when ready does not list queryWords", async () => {
    const { e, log } = await engine("(r,rows)=>({rows})", ["parse", "segment", "cancel"]);
    expect(await e.queryWords(QUERY, ["aa"])).toMatchObject({
      ok: false,
      error: { code: "unsupported_op" },
    });
    expect(sent(log)).toHaveLength(0);
  });

  it("is bad_reply for a used row that does not say which readings matched", async () => {
    const { e } = await engine("(r,rows)=>({rows:rows.map(({matched,...x})=>x)})");
    expect(await e.queryWords(QUERY, ["aa"])).toMatchObject({
      ok: false,
      error: { code: "bad_reply" },
    });
  });

  it("keeps a request within 10,000 words and the request line's size", () => {
    expect(
      queryRequestEnd(
        Array.from({ length: 25_000 }, () => "a"),
        0,
      ),
    ).toBe(10_000);
    const long = Array.from({ length: 100 }, () => "x".repeat(100_000));
    expect(queryRequestEnd(long, 0)).toBe(7);
    expect(queryRequestEnd(["x".repeat(2_000_000), "a"], 0)).toBe(1);
  });
});

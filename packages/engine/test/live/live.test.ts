import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { describe, expect, it } from "vitest";
import { parseTranscript } from "../../src/fake-pangloss.ts";
import {
  CliQueryScreen,
  type SegmentRequest,
  ServeEngine,
  searchMorphemes,
} from "../../src/index.ts";

// Runs only when PANGLOSS_BIN points at a real pangloss binary (see AGENTS.md).
const bin = process.env.PANGLOSS_BIN;

describe.skipIf(!bin)("live pangloss", () => {
  it("advertises the serve interface at the pinned schema", () => {
    const out = execFileSync(bin as string, ["--describe"], { encoding: "utf8" });
    const describe = JSON.parse(out) as {
      interfaces?: { serve?: { schema: string; schemaVersion: number } };
    };
    expect(describe.interfaces?.serve).toMatchObject({
      schema: "pangloss.serve",
      schemaVersion: 4,
    });
  });
});

// Needs a COPY of a project too: VERN_TEST_FWDATA=/tmp/.../Motif-J5-Indonesian.fwdata (never the
// original). The words are Indonesian: one parses (meN- + baca), one does not, one has letters
// outside the alphabet.
const fwdata = process.env.VERN_TEST_FWDATA;

describe.skipIf(!bin || !fwdata)("live ServeEngine", () => {
  it("analyzes three words in full and light mode", async () => {
    const engine = new ServeEngine({ command: bin as string, readyTimeoutMs: 60_000 });
    try {
      expect(await engine.loadProject(fwdata as string)).toEqual({ ok: true, value: undefined });
      expect(engine.state).toMatchObject({ kind: "ready", loadMs: expect.any(Number) });

      const full = async (w: string) => {
        const r = await engine.analyze(w, { detail: "full" });
        if (!r.ok) throw new Error(r.error.message);
        return r.value;
      };
      const light = async (w: string) => {
        const r = await engine.analyze(w, { detail: "light" });
        if (!r.ok) throw new Error(r.error.message);
        return r.value;
      };

      const membaca = await full("membaca");
      expect(membaca.status).toBe("ok");
      expect(membaca.analyses[0]?.morphs.map((m) => [m.headword, m.gloss])).toEqual([
        ["meN", "AV"],
        ["baca", "read"],
      ]);
      expect(await full("waefrathi")).toMatchObject({ status: "no-parse", analyses: [] });
      expect(await full("xqzvk")).toMatchObject({ status: "invalid-shape", analyses: [] });

      expect(await light("membaca")).toMatchObject({
        status: "ok",
        analyses: [],
        signature: "+|mem+?baca",
      });
      expect(await light("waefrathi")).toMatchObject({ status: "no-parse", signature: "-" });
      expect(await light("xqzvk")).toMatchObject({ status: "invalid-shape" });
    } finally {
      await engine.dispose();
    }
  }, 120_000);
});

// `screen --query` then analyze: the root baca (entry id from the Indonesian transcript) is used by
// membaca and not by xqzvk. Same copy of the project, same binary.
describe.skipIf(!bin || !fwdata)("live morpheme search", () => {
  it("confirms membaca for the root baca", async () => {
    const engine = new ServeEngine({ command: bin as string, readyTimeoutMs: 60_000 });
    try {
      expect(await engine.loadProject(fwdata as string)).toEqual({ ok: true, value: undefined });
      const r = await searchMorphemes(
        {
          screen: new CliQueryScreen({
            command: bin as string,
            grammar: fwdata as string,
            timeoutMs: 120_000,
          }),
          engine,
        },
        {
          version: "motif.query.v2",
          from: "wordforms",
          where: { morph: "entry:22821834-bee9-4902-a6bc-8507ab88dfc4" },
        },
        ["membaca", "xqzvk"],
      );
      if (!r.ok) throw new Error(r.error.message);
      expect(r.value.hits.map((h) => [h.wordform, h.answer])).toEqual([["membaca", "confirmed"]]);

      // A stale id is an error, not an empty result.
      const stale = await searchMorphemes(
        {
          screen: new CliQueryScreen({
            command: bin as string,
            grammar: fwdata as string,
            timeoutMs: 120_000,
          }),
          engine,
        },
        {
          version: "motif.query.v2",
          from: "wordforms",
          where: { morph: "entry:00000000-0000-0000-0000-000000000001" },
        },
        ["membaca"],
      );
      expect(stale).toMatchObject({ ok: false, error: { code: "query_refused" } });
    } finally {
      await engine.dispose();
    }
  });
});

// The segment transcript (O41) was recorded from this binary on the same project; replaying each
// request live and mapping it the way the engine does must give the recorded answer.
describe.skipIf(!bin || !fwdata)("live segment", () => {
  it("answers every recorded request as recorded", async () => {
    const entries = parseTranscript(
      readFileSync(new URL("../fixtures/segment.transcript.jsonl", import.meta.url), "utf8"),
    ).entries;
    const engine = new ServeEngine({ command: bin as string, readyTimeoutMs: 60_000 });
    try {
      expect(await engine.loadProject(fwdata as string)).toEqual({ ok: true, value: undefined });
      for (const { request, response } of entries) {
        const { op: _op, ...req } = request;
        const r = await engine.segment(req as unknown as SegmentRequest);
        if (response.type === "error") {
          expect(r).toMatchObject({ ok: false, error: { code: response.code } });
        } else if (response.mode === "words") {
          expect(r).toMatchObject({ ok: true, value: { words: response.words } });
        } else {
          expect(r).toMatchObject({ ok: true, value: { results: response.results } });
        }
      }
    } finally {
      await engine.dispose();
    }
  }, 120_000);
});

// The cancel exchanges (O41) were recorded from this binary; replaying them must give the same
// replies, and an aborted engine call must reach serve as a `cancel`.
describe.skipIf(!bin || !fwdata)("live cancel", () => {
  it("answers every recorded exchange as recorded", async () => {
    const exchanges = readFileSync(
      new URL("../fixtures/cancel.wire.jsonl", import.meta.url),
      "utf8",
    )
      .split("\n")
      .filter(Boolean)
      .slice(1)
      .map((l) => JSON.parse(l) as { send: object[]; recv: object[] });
    const child = spawn(bin as string, ["serve", "--project", fwdata as string, "--guess=false"], {
      stdio: ["pipe", "pipe", "ignore"],
    });
    const lines: string[] = [];
    const waiting: (() => void)[] = [];
    createInterface({ input: child.stdout }).on("line", (l) => {
      lines.push(l);
      waiting.shift()?.();
    });
    const next = async () => {
      while (lines.length === 0) await new Promise<void>((r) => waiting.push(r));
      return JSON.parse(lines.shift() as string) as object;
    };
    try {
      await next(); // ready
      for (const ex of exchanges) {
        for (const m of ex.send) child.stdin.write(`${JSON.stringify(m)}\n`);
        const got = [];
        for (let i = 0; i < ex.recv.length; i++) got.push(await next());
        expect(got).toEqual(ex.recv);
      }
    } finally {
      child.kill();
    }
  }, 120_000);

  it("an aborted segment call returns cancelled and the engine goes on", async () => {
    const engine = new ServeEngine({ command: bin as string, readyTimeoutMs: 60_000 });
    try {
      expect(await engine.loadProject(fwdata as string)).toEqual({ ok: true, value: undefined });
      const ctl = new AbortController();
      const text = "kata lagi dan ".repeat(70_000);
      const p = engine.segment({ mode: "words", text }, { signal: ctl.signal });
      ctl.abort();
      const r = await p;
      // Serve may have finished before the cancel arrived; either way the call ends cleanly.
      expect(r.ok || r.error.code === "cancelled").toBe(true);
      expect(await engine.segment({ mode: "words", text: "kata" })).toMatchObject({
        ok: true,
        value: { words: [{ text: "kata" }] },
      });
    } finally {
      await engine.dispose();
    }
  }, 120_000);
});

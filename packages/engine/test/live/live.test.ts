import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain .mjs script with no types
import { addSpellingMarks } from "../../../../scripts/witness-copy.mjs";
import { parseTranscript } from "../../src/fake-pangloss.ts";
import {
  confirmWord,
  describeHasStemClasses,
  ServeClient,
  ServeEngine,
  type ServeError,
  screenMorphemes,
  supportsOp,
} from "../../src/index.ts";

// Runs only when PANGLOSS_BIN points at a real pangloss binary (see AGENTS.md).
const bin = process.env.PANGLOSS_BIN;

describe.skipIf(!bin)("live pangloss", () => {
  it("says in --describe that inventory answers stemClasses and stems takes words[] and limit", () => {
    const describe = JSON.parse(execFileSync(bin as string, ["--describe"], { encoding: "utf8" }));
    expect(describeHasStemClasses(describe)).toBe(true);
    const stems = describe.interfaces.serveOps.stems;
    expect(stems.batch).toBe("results");
    expect(stems.request).toEqual([
      "words",
      "limit",
      "word",
      "stem",
      "class",
      "timeoutMs",
      "documentId",
      "detail",
      "detailStems",
      "detailLimit",
      "groupByStem",
      "wordCounts",
      "language",
      "grammarId",
    ]);
    expect(stems.choice.parse).toEqual(["morphemes", "rootIndex"]);
    expect(describe.interfaces.serveOps.lexicon.documentSchemaVersion).toBe(2);
  });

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

// Needs a COPY of the MIT conformance witness the transcripts were recorded on:
// VERN_TEST_FWDATA=/tmp/.../project.fwdata, from fieldworks-parser-conformance
// edge-cases/adhoc-prohibition-affix-environment-copies/fieldworks (never the original, never lane data).
const fwdata = process.env.VERN_TEST_FWDATA;

describe.skipIf(!bin || !fwdata)("live ServeEngine", () => {
  it("analyzes words in full and light mode", async () => {
    const engine = new ServeEngine({ command: bin as string, readyTimeoutMs: 60_000 });
    try {
      expect(await engine.loadProject(fwdata as string)).toEqual({ ok: true, value: undefined });
      expect(engine.state).toMatchObject({ kind: "ready", loadMs: expect.any(Number) });

      const analyze = async (w: string, detail: "full" | "light") => {
        const r = await engine.analyze(w, { detail });
        if (!r.ok) throw new Error(r.error.message);
        return r.value;
      };
      const taga = await analyze("taga", "full");
      expect(taga.status).toBe("ok");
      expect(taga.analyses.map((a) => a.morphs.map((m) => m.headword))).toEqual([
        ["ta", "ga"],
        ["ta", "ga"],
      ]);
      expect(await analyze("tada", "full")).toMatchObject({ status: "no-parse", analyses: [] });
      expect(await analyze("zzz", "full")).toMatchObject({ status: "invalid-shape", analyses: [] });
      expect(await analyze("taga", "light")).toMatchObject({ status: "ok", analyses: [] });
      expect(await analyze("tada", "light")).toMatchObject({ status: "no-parse", signature: "-" });
    } finally {
      await engine.dispose();
    }
  }, 120_000);
});

describe.skipIf(!bin || !fwdata)("live suggest with a cost table (#301)", () => {
  // The normal path: `ready.capabilities` lists `keyboardCostTable`, PanGloss builds the table, `suggest` takes it
  // unchanged. A table PanGloss refuses comes back as `bad_request`, so an `ok` answer shows it was accepted.
  it("asks PanGloss for a table, sends it to suggest and gets no bad_request", async (ctx) => {
    const engine = new ServeEngine({
      command: bin as string,
      readyTimeoutMs: 60_000,
      guess: false,
    });
    try {
      expect(await engine.loadProject(fwdata as string)).toEqual({ ok: true, value: undefined });
      if (!supportsOp(engine, "keyboardCostTable")) return ctx.skip();
      const kb = await engine.keyboardCostTable({ layout: "fr-windows" });
      if (!kb.ok) throw new Error(`${kb.error.code}: ${kb.error.message}`);
      expect(kb.value).toMatchObject({ layout: "fr-windows", chosenBy: "layout" });
      const unknown = await engine.keyboardCostTable({ language: "sw" });
      expect(unknown.ok ? "ok" : unknown.error.code).toBe("unknown_keyboard");
      const r = await engine.suggest("taga", {
        costTable: kb.value.costTable,
        maxSuggestions: 5,
      });
      expect(r.ok ? "ok" : `${r.error.code}: ${r.error.message}`).toBe("ok");
    } finally {
      await engine.dispose();
    }
  });
});

describe.skipIf(!bin || !fwdata)("live documentStats and suggest.documentId (v0.55.0 #464)", () => {
  it("opens with maxChecks: 0, boosts repeated word in suggest, reports documentCoverage, and closes", async () => {
    const engine = new ServeEngine({
      command: bin as string,
      readyTimeoutMs: 60_000,
      guess: false,
    });
    try {
      expect(await engine.loadProject(fwdata as string)).toEqual({ ok: true, value: undefined });
      expect(supportsOp(engine, "documentStats")).toBe(true);
      const docId = "file:///tmp/vern-live-doc-stats.md";

      const baseline = await engine.suggest("tga", { maxSuggestions: 5 });
      if (!baseline.ok) throw new Error(baseline.error.message);
      expect(baseline.value.documentCoverage).toBeUndefined();
      expect(baseline.value.suggestions[0]?.word).toBe("ga");

      const opened = await engine.documentStats({
        documentId: docId,
        replace: "taga taga taga taga taga",
        maxChecks: 0,
      });
      expect(opened).toMatchObject({
        ok: true,
        value: {
          documentId: docId,
          open: true,
          openDocs: 1,
          coverage: { state: "partial", reason: "pending", tokens: 5, types: 1 },
        },
      });

      const boosted = await engine.suggest("tga", { documentId: docId, maxSuggestions: 5 });
      if (!boosted.ok) throw new Error(boosted.error.message);
      expect(boosted.value.documentCoverage).toBe("partial");
      expect(boosted.value.suggestions[0]?.word).toBe("taga");

      const closed = await engine.documentStats({ documentId: docId, close: true });
      expect(closed).toMatchObject({
        ok: true,
        value: { documentId: docId, open: false, openDocs: 0, usedBytes: 0 },
      });
    } finally {
      await engine.dispose();
    }
  }, 120_000);
});

describe.skipIf(!bin || !fwdata)("live screen and search", () => {
  const ROOT_GA = "949b5f1e-7bdb-4516-8559-fd35f7360972";
  const query = (id: string) => ({
    version: "motif.query.v2" as const,
    from: "wordforms" as const,
    where: { morph: `entry:${id}` },
  });
  it("screens a root, confirms by parse, and refuses a stale id", async () => {
    const engine = new ServeEngine({
      command: bin as string,
      readyTimeoutMs: 60_000,
      guess: false,
    });
    try {
      expect(await engine.loadProject(fwdata as string)).toEqual({ ok: true, value: undefined });
      const s = await engine.screen([{ kind: "root", id: ROOT_GA }], ["ga", "taga", "tada", "da"]);
      expect(s.ok && s.value.rows.map((r) => r.answer)).toEqual(["maybe", "maybe", "no", "no"]);
      const screened = await screenMorphemes({ engine }, query(ROOT_GA), [
        "ga",
        "taga",
        "tada",
        "da",
      ]);
      if (!screened.ok) throw new Error(screened.error.message);
      // The untraced parse names forms; the lexicon says which entry owns them (here: from one trace).
      const traced = await engine.analyze("ga");
      const owner = traced.ok
        ? traced.value.analyses[0]?.morphs.find((m) => m.entryId === ROOT_GA)
        : undefined;
      const lexicon = { entryOfForm: (f: string) => (f === owner?.formId ? ROOT_GA : undefined) };
      const used: string[] = [];
      for (const row of screened.value.rows.filter((r) => r.answer !== "no")) {
        const c = await confirmWord({ engine, lexicon }, screened.value.objects, row.wordform);
        if (c.ok && c.value.kind === "used") used.push(row.wordform);
      }
      expect(used).toEqual(["ga", "taga"]);
      const stale = await screenMorphemes(
        { engine },
        query("00000000-0000-0000-0000-000000000001"),
        ["ga"],
      );
      expect(stale).toMatchObject({ ok: false, error: { code: "query_refused" } });
    } finally {
      await engine.dispose();
    }
  }, 120_000);
});

/** Timings differ run to run; every other byte of a reply must be what was recorded. */
const stable = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(stable);
  if (typeof v !== "object" || v === null) return v;
  return Object.fromEntries(
    Object.entries(v)
      .filter(([k]) => !/(Seconds|Ns|Ms)$/.test(k))
      .map(([k, x]) => [k, stable(x)]),
  );
};

/**
 * PanGloss builds its screen in the background after the first `suggest`; until it is built a suggest answers
 * `screen: "building"` capped at edit 1, which is not what the transcripts recorded. Ask a word no transcript holds until
 * the screen is `used`, so the replay starts from the state it was recorded in. Never loosens the comparison.
 */
async function waitForScreen(client: ServeClient, seconds = 90): Promise<void> {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    const r = (await client.request("suggest", {
      word: "zzqxjvw",
      maxSuggestions: 10,
      timeoutMs: 1000,
    })) as { results?: { screen?: string }[]; screen?: string };
    if ((r.screen ?? r.results?.[0]?.screen) === "used") return;
    if (Date.now() > until) throw new Error(`screen not built after ${seconds} s`);
    await new Promise((ok) => setTimeout(ok, 500));
  }
}

// Every recorded transcript was recorded from this binary on the witness; replaying each request
// live must give the recorded reply, so the recordings cannot drift from what the pin does.
describe.skipIf(!bin || !fwdata)("live transcripts", () => {
  for (const name of [
    "witness",
    "segment",
    "lexicon",
    "spelling",
    "lexicon-entry",
    "document-stats",
  ]) {
    it(`replays ${name}.transcript.jsonl as recorded`, async () => {
      // spelling was recorded on the witness copy plus the SPELLING_MARKS wordforms (scripts/witness-copy.mjs).
      let project = fwdata as string;
      if (name === "spelling") {
        const dir = mkdtempSync(join(tmpdir(), "vern-spelling-"));
        project = join(dir, "w.fwdata");
        copyFileSync(fwdata as string, project);
        addSpellingMarks(project);
      }
      const { entries } = parseTranscript(
        readFileSync(new URL(`../fixtures/${name}.transcript.jsonl`, import.meta.url), "utf8"),
      );
      const client = new ServeClient({
        command: bin as string,
        args: ["serve", "--project", project, "--guess=false"],
        readyTimeoutMs: 60_000,
      });
      try {
        await client.start();
        if (name === "spelling")
          expect(
            ((client.ready?.diagnostics ?? []) as { code: string }[]).map((d) => d.code).sort(),
          ).toEqual([
            "fwdata.conflicting-spelling-marks",
            "fwdata.missing-required-field",
            "fwdata.unrecognized-enum-value",
          ]);
        if (entries.some((e) => (e.request as { op?: string }).op === "suggest"))
          await waitForScreen(client);
        for (const { request, response } of entries) {
          // vern sends no per-request bounds (the session's serve flags apply), so ServeClient refuses
          // `maxWork`; that recorded stop reply is the shape the unit tests map, not a live replay.
          if ("maxWork" in request) continue;
          const { op, ...params } = request as { op: string } & Record<string, unknown>;
          const got = await client.request(op, params).then(
            ({ id: _id, ...r }) => r,
            (e: ServeError) => ({ type: "error", code: e.code }),
          );
          const want =
            response.type === "error" ? { type: "error", code: response.code } : response;
          expect(stable(got), JSON.stringify(request).slice(0, 120)).toEqual(stable(want));
        }
      } finally {
        await client.dispose();
      }
    }, 240_000); // ready (up to 60 s) + the screen wait (up to 90 s) + the replay
  }
});

// stems and inventory transcripts were recorded on PanGloss's own HermitCrab XML grammar (stems-guess.xml, which sits in the
// repo, and a copy with one two-POS entry), so this replay needs only the binary.
describe.skipIf(!bin)("live stems and inventory", () => {
  for (const [name, grammar] of [
    ["stems", "stems-guess"],
    ["inventory-stem-classes", "stems-guess"],
    ["inventory-cannot-add", "stems-guess-two-pos"],
  ] as const)
    it(`replays ${name}.transcript.jsonl as recorded`, async () => {
      const { entries } = parseTranscript(
        readFileSync(new URL(`../fixtures/${name}.transcript.jsonl`, import.meta.url), "utf8"),
      );
      const client = new ServeClient({
        command: bin as string,
        args: [
          "serve",
          "--project",
          fileURLToPath(new URL(`../fixtures/grammars/${grammar}.xml`, import.meta.url)),
          "--guess=false",
        ],
        readyTimeoutMs: 60_000,
      });
      try {
        await client.start();
        for (const { request, response } of entries) {
          const { op, ...params } = request as { op: string } & Record<string, unknown>;
          const { id: _id, ...got } = await client.request(op, params);
          expect(stable(got), JSON.stringify(request)).toEqual(stable(response));
        }
      } finally {
        await client.dispose();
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
        // A cancelled `screen` answers while the cascade is still building in the background (serve starts it at open): on a
        // slow machine the build is `stopped` by the cancel, on a fast one it finished. That is timing, so its build and
        // cost counters are left out of the comparison; the id, rows, counts and stop reason are not.
        const stable = (m: object) => {
          const { build, screen, ...rest } = m as Record<string, unknown>;
          return (rest as { op?: string; stopReason?: string }).op === "screen" &&
            (rest as { stopReason?: string }).stopReason === "cancelled"
            ? rest
            : m;
        };
        expect(got.map(stable)).toEqual(ex.recv.map(stable));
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

// textPolicy (PanGloss v0.48.0, #1460) on PanGloss's own HermitCrab XML grammar, so only the binary is needed.
const xmlGrammar = fileURLToPath(new URL("../fixtures/grammars/stems-guess.xml", import.meta.url));
describe.skipIf(!bin)("live textPolicy", () => {
  it("replays text-policy.transcript.jsonl as recorded", async () => {
    const { entries } = parseTranscript(
      readFileSync(new URL("../fixtures/text-policy.transcript.jsonl", import.meta.url), "utf8"),
    );
    const client = new ServeClient({
      command: bin as string,
      args: ["serve", "--project", xmlGrammar, "--guess=false"],
      readyTimeoutMs: 60_000,
    });
    try {
      await client.start();
      for (const { request, response } of entries) {
        const { op, ...params } = request as { op: string } & Record<string, unknown>;
        const got = await client.request(op, params).then(
          ({ id: _id, ...r }) => r,
          (e: ServeError) => ({
            type: "error",
            code: e.code,
            message: e.message,
            ...(e.line !== undefined ? { line: e.line } : {}),
            ...(e.column !== undefined ? { column: e.column } : {}),
          }),
        );
        expect(stable(got), JSON.stringify(request).slice(0, 120)).toEqual(stable(response));
      }
    } finally {
      await client.dispose();
    }
  }, 120_000);

  it("takes a file by path, hands the host's files at a start, and the stamp follows", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-textpolicy-live-"));
    const file = join(dir, "text-policy.toml");
    writeFileSync(file, 'format = "pangloss-text-policy/v1"\n[non_word_rules]\nurls = true\n');
    const first = new ServeEngine({ command: bin as string, readyTimeoutMs: 60_000, guess: false });
    try {
      expect(await first.loadProject(xmlGrammar)).toEqual({ ok: true, value: undefined });
      const ready = first.state.kind === "ready" ? first.state.inputsStamp : undefined;
      const set = await first.textPolicy({ mode: "set", path: file });
      expect(set).toMatchObject({
        ok: true,
        value: {
          changed: true,
          hasWorkspaceOverride: true,
          policy: { nonWordRules: { urls: true, emails: false } },
        },
      });
      const stamp = set.ok ? set.value.inputsStamp : "";
      expect(stamp).toMatch(/^[0-9a-f]{64}$/);
      expect(stamp).not.toBe(ready);
      expect(first.state).toMatchObject({ kind: "ready", inputsStamp: stamp });
      // `ignored` is all Vern reads of the verdict; `source: "policy"` and `ruleId` are in the recorded transcript's wire reply.
      const verdicts = await first.check(["https://example.org/x"]);
      expect(verdicts).toMatchObject({ ok: true, value: [{ status: "ignored" }] });
    } finally {
      await first.dispose();
    }

    // A serve started with the host's files holds the same policy before ready: the same stamp, so a restart rechecks nothing.
    const text = readFileSync(file, "utf8");
    const log: string[] = [];
    const second = new ServeEngine({
      command: bin as string,
      readyTimeoutMs: 60_000,
      guess: false,
      onLog: (l) => log.push(l),
      textPolicy: () => [{ mode: "set", document: text }],
    });
    try {
      expect(await second.loadProject(xmlGrammar)).toEqual({ ok: true, value: undefined });
      const got = await second.textPolicy({});
      expect(got).toMatchObject({
        ok: true,
        value: { changed: false, hasWorkspaceOverride: true },
      });
      expect(second.state).toMatchObject({
        kind: "ready",
        inputsStamp: got.ok ? got.value.inputsStamp : "",
      });
      expect(log.some((l) => l.includes("text policy not sent"))).toBe(false);
    } finally {
      await second.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it("skips a refused file at a start without failing the load", async () => {
    const log: string[] = [];
    const e = new ServeEngine({
      command: bin as string,
      readyTimeoutMs: 60_000,
      guess: false,
      onLog: (l) => log.push(l),
      textPolicy: () => [
        {
          mode: "set",
          document: 'format = "pangloss-text-policy/v1"\n[non_word_rules]\nnope = true\n',
        },
        {
          mode: "set",
          document: 'format = "pangloss-text-policy/v1"\n[non_word_rules]\nemails = true\n',
        },
      ],
    });
    try {
      expect(await e.loadProject(xmlGrammar)).toEqual({ ok: true, value: undefined });
      expect(log.filter((l) => l.includes("text policy not sent after start")).length).toBe(1);
      expect(await e.textPolicy({})).toMatchObject({
        ok: true,
        value: { policy: { nonWordRules: { emails: true } } },
      });
    } finally {
      await e.dispose();
    }
  }, 120_000);

  it("patches wordLists and textPolicy losslessly without changing session state (v0.54.0 #1746)", async () => {
    const e = new ServeEngine({ command: bin as string, readyTimeoutMs: 60_000, guess: false });
    try {
      expect(await e.loadProject(xmlGrammar)).toEqual({ ok: true, value: undefined });
      const initialStamp = e.state.kind === "ready" ? e.state.inputsStamp : undefined;

      const wl = await e.patchWordLists({
        document:
          '\uFEFF# keep top\r\nformat = "pangloss-word-lists/v2"\r\nlanguage = "zz-other"\r\naccepted = [\r\n  # keep entry comment\r\n  "alpha",\r\n]\r\nignored = []\r\n',
        edits: [
          { op: "add", list: "accepted", words: ["beta"] },
          { op: "add", list: "ignored", words: ["alpha"], onConflict: "move" },
        ],
      });
      expect(wl.ok).toBe(true);
      if (wl.ok) {
        expect(wl.value.changed).toBe(false);
        expect(wl.value.documentChanged).toBe(true);
        expect(wl.value.patchedDocument?.startsWith("\uFEFF# keep top\r\n")).toBe(true);
        expect(wl.value.patchedDocument).toContain("# keep entry comment\r\n");
      }
      expect(e.acceptedWordList("zz-other")).toBeUndefined();

      const tp = await e.patchTextPolicy({
        document:
          '\uFEFF# top\r\nformat = "pangloss-text-policy/v1"\r\nlanguage = "zz-other"\r\n\r\n[non_word_rules]\r\n# keep\r\nurls = true\r\n',
        edits: [
          { op: "setNonWordRule", key: "urls", value: false },
          { op: "listAdd", list: "joiners", value: "-" },
        ],
      });
      expect(tp.ok).toBe(true);
      if (tp.ok) {
        expect(tp.value.changed).toBe(false);
        expect(tp.value.documentChanged).toBe(true);
        expect(tp.value.removed).toBe(false);
        expect(tp.value.patchedDocument?.startsWith("\uFEFF# top\r\n")).toBe(true);
        expect(tp.value.patchedDocument).toContain("# keep\r\n");
      }
      expect(e.state.kind === "ready" ? e.state.inputsStamp : undefined).toBe(initialStamp);

      const bad = await e.patchTextPolicy({
        document: 'format = "pangloss-text-policy/v1"\n[non_word_rules]\nurls = [broken\n',
        edits: [{ op: "setNonWordRule", key: "urls", value: false }],
      });
      expect(bad).toMatchObject({
        ok: false,
        error: { code: "bad_request", line: 3, column: 15 },
      });
    } finally {
      await e.dispose();
    }
  }, 120_000);
});

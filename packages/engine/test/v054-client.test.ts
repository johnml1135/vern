import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CachingEngine,
  FakeEngine,
  type PanGlossEngine,
  ServeClient,
  ServeEngine,
  type TextPolicyOutcome,
  type WordAnalysis,
  type WordListsReport,
} from "../src/index.ts";
import { mapTextPolicy } from "../src/spell/text-policy-map.ts";
import { mapWordLists } from "../src/spell/word-lists-map.ts";

const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const fixture = (name: string) =>
  fileURLToPath(new URL(`./fixtures/${name}.transcript.jsonl`, import.meta.url));

const readTranscript = (name: string) =>
  readFileSync(fixture(name), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

describe("PanGloss v0.54.0 #1746 wordLists mode: patch", () => {
  it("replays recorded v0.54.0 word-lists-patch transcript without altering session state", async () => {
    const e = new ServeEngine({ command: process.execPath, prefixArgs: [fake] });
    try {
      expect(await e.loadProject(fixture("word-lists-patch"))).toEqual({
        ok: true,
        value: undefined,
      });
      const initialStamp = e.state.kind === "ready" ? e.state.inputsStamp : undefined;
      expect(e.state.kind === "ready" && e.state.capabilities?.includes("predict")).toBe(true);
      expect(e.state.kind === "ready" && e.state.capabilities?.includes("constrain")).toBe(true);

      const fresh = await e.patchWordLists({
        language: "zz-nonexistent",
        edits: [{ op: "add", list: "accepted", words: ["bama"] }],
      });
      expect(fresh).toMatchObject({
        ok: true,
        value: {
          language: "zz-nonexistent",
          accepted: 1,
          ignored: 0,
          changed: false,
          documentChanged: true,
        },
      });
      if (fresh.ok) {
        expect(fresh.value.patchedDocument).toContain('language = "zz-nonexistent"');
        expect(fresh.value.patchedDocument).toContain('"bama"');
      }
      expect(e.acceptedWordList("zz-nonexistent")).toBeUndefined();
      expect(e.state.kind === "ready" ? e.state.inputsStamp : undefined).toBe(initialStamp);

      const kept = await e.patchWordLists({
        document:
          '\uFEFF# header\r\nformat = "pangloss-word-lists/v2"\r\nlanguage = "en"\r\naccepted = [\r\n  # keep me\r\n  "alpha",\r\n]\r\nignored = []\r\n',
        edits: [
          { op: "add", list: "accepted", words: ["beta"] },
          { op: "add", list: "ignored", words: ["alpha"], onConflict: "move" },
        ],
      });
      expect(kept.ok).toBe(true);
      if (kept.ok) {
        expect(kept.value.changed).toBe(false);
        expect(kept.value.documentChanged).toBe(true);
        expect(kept.value.patchedDocument?.startsWith("\uFEFF# header\r\n")).toBe(true);
        expect(kept.value.patchedDocument).toContain("# keep me\r\n");
        expect(kept.value.patchedDocument).toContain('"beta"');
        expect(kept.value.patchedDocument).toContain('"alpha"');
      }
      expect(e.acceptedWordList("en")).toBeUndefined();

      const skipped = await e.patchWordLists({
        document:
          'format = "pangloss-word-lists/v2"\nlanguage = "en"\naccepted = [\n  "alpha",\n]\nignored = []\n',
        edits: [{ op: "add", list: "ignored", words: ["alpha"], onConflict: "skip" }],
      });
      expect(skipped).toMatchObject({
        ok: true,
        value: { accepted: 1, ignored: 0, changed: false, documentChanged: false },
      });

      const removed = await e.patchWordLists({
        document:
          'format = "pangloss-word-lists/v2"\nlanguage = "en"\naccepted = []\nignored = [\n  "alpha",\n]\n',
        edits: [{ op: "remove", list: "ignored", words: ["alpha"] }],
      });
      expect(removed).toMatchObject({
        ok: true,
        value: { accepted: 0, ignored: 0, changed: false, documentChanged: true },
      });

      const refused = await e.patchWordLists({
        document: 'format = "pangloss-word-lists/v2"\nlanguage = "en"\naccepted = ["oops\n',
        edits: [{ op: "add", list: "accepted", words: ["x"] }],
      });
      expect(refused).toMatchObject({
        ok: false,
        error: { code: "bad_request", line: 3, column: 18 },
      });
    } finally {
      await e.dispose();
    }
  });

  it("maps patch fields and rejects malformed optional patch fields", () => {
    const lines = readTranscript("word-lists-patch");
    const response = (lines[2] as { response: Record<string, unknown> }).response;
    expect(mapWordLists({ id: "1", type: "result", ...response })).toMatchObject({
      ok: true,
      value: { changed: false, documentChanged: true },
    });
    expect(
      mapWordLists({ id: "1", type: "result", ...response, documentChanged: "yes" }),
    ).toMatchObject({
      ok: false,
      error: { code: "bad_reply" },
    });
    expect(
      mapWordLists({ id: "1", type: "result", ...response, patchedDocument: 42 }),
    ).toMatchObject({
      ok: false,
      error: { code: "bad_reply" },
    });
  });

  it("passes ServeClient field validation for wordLists patch requests", async () => {
    const client = new ServeClient({
      command: process.execPath,
      args: [fake, fixture("word-lists-patch")],
    });
    try {
      await client.start();
      const res = await client.request("wordLists", {
        mode: "patch",
        language: "zz-nonexistent",
        edits: [{ op: "add", list: "accepted", words: ["bama"] }],
      });
      expect(res.documentChanged).toBe(true);
      await expect(
        client.request("wordLists", {
          mode: "patch",
          language: "zz-nonexistent",
          edits: [{ op: "add", list: "accepted", words: ["bama"], bogusField: true }],
        }),
      ).rejects.toMatchObject({ code: "bad_request" });
    } finally {
      await client.dispose();
    }
  });
});

describe("PanGloss v0.54.0 #1746 textPolicy mode: patch", () => {
  it("replays recorded v0.54.0 text-policy-patch transcript including bare removal and line/column refusal", async () => {
    const e = new ServeEngine({ command: process.execPath, prefixArgs: [fake] });
    try {
      expect(await e.loadProject(fixture("text-policy-patch"))).toEqual({
        ok: true,
        value: undefined,
      });
      const initialStamp = e.state.kind === "ready" ? e.state.inputsStamp : undefined;

      const fresh = await e.patchTextPolicy({
        language: "zz-nonexistent",
        edits: [{ op: "setNonWordRule", key: "urls", value: false }],
      });
      expect(fresh).toMatchObject({
        ok: true,
        value: { changed: false, documentChanged: true, removed: false },
      });
      if (fresh.ok) {
        expect(fresh.value.patchedDocument).toContain('language = "zz-nonexistent"');
        expect(fresh.value.patchedDocument).toContain("urls = false");
      }

      const kept = await e.patchTextPolicy({
        document:
          '\uFEFF# keep top\r\nformat = "pangloss-text-policy/v1"\r\nlanguage = "en"\r\n\r\n[non_word_rules]\r\n# keep rule\r\nurls = true\r\n',
        edits: [
          { op: "setNonWordRule", key: "urls", value: false },
          { op: "setAllCapsMinLen", value: 4 },
          { op: "listAdd", list: "joiners", value: "-" },
          { op: "equivalenceAdd", rule: { id: "eq1", from: "ph", to: "f", note: "digraph" } },
        ],
      });
      expect(kept.ok).toBe(true);
      if (kept.ok) {
        expect(kept.value.changed).toBe(false);
        expect(kept.value.documentChanged).toBe(true);
        expect(kept.value.removed).toBe(false);
        expect(kept.value.patchedDocument?.startsWith("\uFEFF# keep top\r\n")).toBe(true);
        expect(kept.value.patchedDocument).toContain("# keep rule\r\n");
        expect(kept.value.patchedDocument).toContain("[segmentation.joiners]");
        expect(kept.value.patchedDocument).toContain("[normalization.equivalences]");
      }

      const updated = await e.patchTextPolicy({
        document:
          'format = "pangloss-text-policy/v1"\nlanguage = "en"\n\n[normalization]\nequivalences = [{ id = "eq1", from = "ph", to = "f" }]\n',
        edits: [
          { op: "equivalenceUpdate", rule: { id: "eq1", from: "ph", to: "p" } },
          { op: "listReplace", list: "contactLanguages", values: ["fr", "en"] },
        ],
      });
      expect(updated.ok).toBe(true);
      if (updated.ok) {
        expect(updated.value.patchedDocument).toContain('to = "p"');
        expect(updated.value.patchedDocument).toContain("[contact_languages.ordered]");
      }

      const bare = await e.patchTextPolicy({
        document:
          'format = "pangloss-text-policy/v1"\nlanguage = "en"\n\n[non_word_rules]\nurls = false\n',
        edits: [{ op: "setNonWordRule", key: "urls", value: null }],
      });
      expect(bare.ok).toBe(true);
      if (bare.ok) {
        expect(bare.value.changed).toBe(false);
        expect(bare.value.documentChanged).toBe(true);
        expect(bare.value.removed).toBe(true);
        expect(bare.value.patchedDocument).toBeUndefined();
      }

      const refused = await e.patchTextPolicy({
        document: 'format = "pangloss-text-policy/v1"\n[non_word_rules]\nurls = [broken\n',
        edits: [{ op: "setNonWordRule", key: "urls", value: false }],
      });
      expect(refused).toMatchObject({
        ok: false,
        error: { code: "bad_request", line: 3, column: 15 },
      });
      expect(e.state.kind === "ready" ? e.state.inputsStamp : undefined).toBe(initialStamp);
    } finally {
      await e.dispose();
    }
  });

  it("maps patch fields and rejects malformed optional patch fields", () => {
    const lines = readTranscript("text-policy-patch");
    const response = (lines[2] as { response: Record<string, unknown> }).response;
    expect(mapTextPolicy({ id: "1", type: "result", ...response })).toMatchObject({
      ok: true,
      value: { changed: false, documentChanged: true, removed: false },
    });
    expect(mapTextPolicy({ id: "1", type: "result", ...response, removed: "no" })).toMatchObject({
      ok: false,
      error: { code: "bad_reply" },
    });
  });

  it("passes ServeClient field validation for textPolicy patch requests", async () => {
    const client = new ServeClient({
      command: process.execPath,
      args: [fake, fixture("text-policy-patch")],
    });
    try {
      await client.start();
      const res = await client.request("textPolicy", {
        mode: "patch",
        language: "zz-nonexistent",
        edits: [{ op: "setNonWordRule", key: "urls", value: false }],
      });
      expect(res.documentChanged).toBe(true);
      await expect(
        client.request("textPolicy", {
          mode: "patch",
          document: 'format = "pangloss-text-policy/v1"\n',
          edits: [{ op: "equivalenceAdd", rule: { id: "1", from: "a", to: "b", extra: 1 } }],
        }),
      ).rejects.toMatchObject({ code: "bad_request" });
    } finally {
      await client.dispose();
    }
  });
});

describe("CachingEngine non-invalidation & FakeEngine patch parity", () => {
  it("CachingEngine does not clear cached analyses when patchWordLists or patchTextPolicy runs", async () => {
    const analysis: WordAnalysis = {
      word: "kata",
      detail: "full",
      status: "ok",
      analyses: [],
      signature: "+|kata",
      capped: false,
      workSteps: 1,
      guessed: false,
      elapsedMs: 1,
    };
    const fakeEngine = new FakeEngine({
      heldLanguages: ["en"],
      analyses: { kata: analysis },
      known: ["kata"],
    });
    await fakeEngine.loadProject("/tmp/fake");

    // FakeEngine has no grammarId, so wrap with a cacheable stub matching v053-client.test.ts.
    let analyzes = 0;
    const stub: PanGlossEngine = {
      state: {
        kind: "ready",
        project: "/tmp/fake",
        loadMs: 0,
        grammar: { grammarId: "pg1:a:b:0.54.0+1", cacheable: true },
      },
      onStateChange: () => () => {},
      loadProject: (p) => fakeEngine.loadProject(p),
      analyze: (word, opts) => {
        analyzes++;
        return fakeEngine.analyze(word, opts);
      },
      readings: (w, opts) => fakeEngine.readings(w, opts),
      screen: (o, w, opts) => fakeEngine.screen(o, w, opts),
      segment: (req, opts) => fakeEngine.segment(req, opts),
      check: (w, opts) => fakeEngine.check(w, opts),
      suggest: (w, opts) => fakeEngine.suggest(w, opts),
      stems: (w, opts) => fakeEngine.stems(w, opts),
      stemPreview: (w, s, c, opts) => fakeEngine.stemPreview(w, s, c, opts),
      inventory: (opts) => fakeEngine.inventory(opts),
      lexicon: (d, opts) => fakeEngine.lexicon(d, opts),
      wordLists: (req, opts) => fakeEngine.wordLists(req, opts),
      patchWordLists: (req, opts) => fakeEngine.patchWordLists(req, opts),
      textPolicy: async (req, opts) => {
        const r = await fakeEngine.textPolicy(req, opts);
        if (r.ok && req.mode === "patch") {
          return { ok: true, value: { ...r.value, changed: true } as TextPolicyOutcome };
        }
        return r;
      },
      patchTextPolicy: (req, opts) => fakeEngine.patchTextPolicy(req, opts),
      dispose: () => fakeEngine.dispose(),
    };

    const caching = new CachingEngine(stub);
    expect((await caching.analyze("kata")).ok).toBe(true);
    expect(analyzes).toBe(1);

    const wlPatch = await caching.patchWordLists({
      language: "zz-other",
      edits: [{ op: "add", list: "accepted", words: ["kata"] }],
    });
    expect(wlPatch.ok).toBe(true);
    const tpPatch = await caching.patchTextPolicy({
      language: "zz-other",
      edits: [{ op: "setNonWordRule", key: "urls", value: false }],
    });
    expect(tpPatch.ok).toBe(true);

    // Calling textPolicy({ mode: "patch" }) directly never clears cache even if changed were true.
    await caching.textPolicy({
      mode: "patch",
      language: "zz-other",
      edits: [{ op: "setNonWordRule", key: "urls", value: true }],
    });

    expect((await caching.analyze("kata")).ok).toBe(true);
    expect(analyzes).toBe(1);
    expect(fakeEngine.acceptedWordList("zz-other")).toBeUndefined();
  });

  it("FakeEngine preserves BOM/CRLF/comments, handles nested deltas and bare sub-tables, and validates errors", async () => {
    const f = new FakeEngine({ heldLanguages: ["en"], analyses: {}, known: [] });
    await f.loadProject("/tmp/fake");

    const wl = await f.patchWordLists({
      document:
        '\uFEFF# header\r\nformat = "pangloss-word-lists/v2"\r\nlanguage = "zz"\r\naccepted = [\r\n  # keep me\r\n  "alpha",\r\n] # trailing\r\nignored = [] # keep empty note\r\n',
      edits: [
        { op: "add", list: "accepted", words: ["beta"] },
        { op: "add", list: "ignored", words: ["alpha"], onConflict: "move" },
      ],
    });
    expect(wl.ok).toBe(true);
    if (wl.ok) {
      const v: WordListsReport = wl.value;
      expect(v.changed).toBe(false);
      expect(v.documentChanged).toBe(true);
      expect(v.accepted).toBe(1);
      expect(v.ignored).toBe(1);
      expect(v.patchedDocument?.startsWith("\uFEFF# header\r\n")).toBe(true);
      expect(v.patchedDocument).toContain("# keep me\r\n");
      expect(v.patchedDocument).toContain("# trailing\r\n");
      expect(v.patchedDocument).toContain("# keep empty note\r\n");
    }
    expect(f.acceptedWordList("zz")).toBeUndefined();

    expect(
      await f.patchWordLists({
        document:
          'format = "pangloss-word-lists/v2"\nlanguage = "en"\naccepted = []\nignored = []\n',
        path: "/tmp/other.toml",
        edits: [],
      }),
    ).toMatchObject({ ok: false, error: { code: "bad_request" } });

    const wlErr = await f.patchWordLists({
      document: 'format = "pangloss-word-lists/v2"\nlanguage = "en"\naccepted = ["oops\n',
      edits: [{ op: "add", list: "accepted", words: ["x"] }],
    });
    expect(wlErr).toMatchObject({
      ok: false,
      error: { code: "bad_request", line: expect.any(Number), column: expect.any(Number) },
    });

    const tp = await f.patchTextPolicy({
      document:
        '\uFEFF# top\r\nformat = "pangloss-text-policy/v1"\r\nlanguage = "zz"\r\n\r\n[non_word_rules]\r\n# keep\r\nurls = true\r\n\r\n[segmentation.joiners]\r\nadd = ["\'"]\r\n\r\n[normalization.equivalences]\r\nadd = [{ id = "eq0", from = "ae", to = "e" }]\r\n',
      edits: [
        { op: "setNonWordRule", key: "urls", value: false },
        { op: "listAdd", list: "joiners", value: "-" },
        { op: "equivalenceAdd", rule: { id: "eq1", from: "ph", to: "f" } },
      ],
    });
    expect(tp.ok).toBe(true);
    if (tp.ok) {
      expect(tp.value.changed).toBe(false);
      expect(tp.value.documentChanged).toBe(true);
      expect(tp.value.removed).toBe(false);
      expect(tp.value.patchedDocument?.startsWith("\uFEFF# top\r\n")).toBe(true);
      expect(tp.value.patchedDocument).toContain("# keep\r\n");
      // Existing nested entries must be preserved, not overwritten.
      expect(tp.value.patchedDocument).toContain('add = ["\'", "-"]');
      expect(tp.value.patchedDocument).toContain('id = "eq0"');
      expect(tp.value.patchedDocument).toContain('id = "eq1"');
    }

    const tpBare = await f.patchTextPolicy({
      document:
        'format = "pangloss-text-policy/v1"\nlanguage = "en"\n\n[segmentation.joiners]\nadd = ["-"]\n',
      edits: [{ op: "listReset", list: "joiners" }],
    });
    expect(tpBare).toMatchObject({
      ok: true,
      value: { changed: false, documentChanged: true, removed: true },
    });
    if (tpBare.ok) expect(tpBare.value.patchedDocument).toBeUndefined();

    expect(
      await f.patchTextPolicy({
        document: 'format = "pangloss-text-policy/v1"\n',
        path: "/tmp/other.toml",
        edits: [],
      }),
    ).toMatchObject({ ok: false, error: { code: "bad_request" } });

    expect(
      await f.patchTextPolicy({
        language: "en",
        edits: [{ op: "setAllCapsMinLen", value: 0 }],
      }),
    ).toMatchObject({ ok: false, error: { code: "bad_request" } });

    const tpErr = await f.patchTextPolicy({
      document: 'format = "pangloss-text-policy/v1"\n[non_word_rules]\nurls = [broken\n',
      edits: [{ op: "setNonWordRule", key: "urls", value: false }],
    });
    expect(tpErr).toMatchObject({
      ok: false,
      error: { code: "bad_request", line: expect.any(Number), column: expect.any(Number) },
    });

    const dupAdd = await f.patchTextPolicy({
      document:
        'format = "pangloss-text-policy/v1"\nlanguage = "ta"\n\n[normalization.equivalences]\nadd = [\n  { id = "saltillo", from = "ʼ", to = "\'" },\n]\n',
      edits: [{ op: "equivalenceAdd", rule: { id: "saltillo", from: "x", to: "y" } }],
    });
    expect(dupAdd).toMatchObject({
      ok: false,
      error: { code: "bad_request", message: expect.stringMatching(/duplicate equivalence id/) },
    });

    const dupBase = await f.patchTextPolicy({
      document:
        'format = "pangloss-text-policy/v1"\nlanguage = "ta"\n\n[normalization]\nequivalences = [{ id = "saltillo", from = "ʼ", to = "\'" }]\n',
      edits: [{ op: "equivalenceAdd", rule: { id: "saltillo", from: "x", to: "y" } }],
    });
    expect(dupBase).toMatchObject({
      ok: false,
      error: { code: "bad_request", message: expect.stringMatching(/duplicate equivalence id/) },
    });

    const updRemoved = await f.patchTextPolicy({
      document:
        'format = "pangloss-text-policy/v1"\nlanguage = "ta"\n\n[normalization.equivalences]\nremove = ["saltillo"]\n',
      edits: [{ op: "equivalenceUpdate", rule: { id: "saltillo", from: "ʼ", to: "ʔ" } }],
    });
    expect(updRemoved.ok).toBe(true);
    if (updRemoved.ok) {
      expect(updRemoved.value.patchedDocument).toContain('remove = ["saltillo"]');
      expect(updRemoved.value.patchedDocument).toContain('id = "saltillo", from = "ʼ", to = "ʔ"');
    }
  });
});

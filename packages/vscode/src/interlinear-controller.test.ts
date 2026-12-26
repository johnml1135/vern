import type { Result, WordAnalysis } from "@vern/engine";
import type { WsInfo } from "@vern/fieldworks/types";
import {
  type InterlinearDocPayload,
  type InterlinearGlossesPayload,
  type InterlinearMode,
  type InterlinearStatusPayload,
  wordKey,
} from "@vern/ui/host";
import { describe, expect, it, vi } from "vitest";
import { InterlinearController } from "./interlinear-controller.ts";

const ws: WsInfo[] = [{ id: "sw", kind: "vern", isDefault: true, rtl: false, ldml: "none" }];

function parsedWord(word: string, form: string, gloss: string): WordAnalysis {
  return {
    word,
    status: "ok",
    detail: "full",
    capped: false,
    guessed: false,
    workSteps: 1,
    elapsedMs: 1,
    analyses: [
      {
        id: `a-${word}`,
        index: 0,
        surface: word,
        guessed: false,
        morphs: [
          {
            form,
            formWs: "sw",
            headword: form,
            gloss,
            glossWs: "en",
            kind: "stem",
            entryId: `e-${word}`,
            formId: `f-${word}`,
            msaId: `m-${word}`,
            guessed: false,
          },
        ],
      },
    ],
  };
}

function makeHarness(overrides: { hasProject?: boolean; mode?: InterlinearMode } = {}) {
  let hasProject = overrides.hasProject ?? true;
  let mode: InterlinearMode = overrides.mode ?? "glosses";
  const docs: InterlinearDocPayload[] = [];
  const glossBatches: InterlinearGlossesPayload[] = [];
  const statuses: InterlinearStatusPayload[] = [];
  const analyzed: string[] = [];
  const routeWords = vi.fn(async (file: { text: string }) => {
    const words: { text: string; start: number; end: number; project: string; lang: string }[] = [];
    const re = /[A-Za-z]+/g;
    let m = re.exec(file.text);
    while (m !== null) {
      words.push({
        text: m[0],
        start: m.index,
        end: m.index + m[0].length,
        project: "swh",
        lang: "sw",
      });
      m = re.exec(file.text);
    }
    return {
      ok: true as const,
      value: { words, unrouted: 0, unroutedLanguages: [], unroutedNoLanguageWords: 0 },
    };
  });
  const analyzeWord = vi.fn(
    async (_project: string, word: string, _signal: AbortSignal): Promise<Result<WordAnalysis>> => {
      analyzed.push(word);
      return { ok: true as const, value: parsedWord(word, word, `${word}-gloss`) };
    },
  );
  const applyEdit = vi.fn(async () => true);
  const ctrl = new InterlinearController({
    hasProject: () => hasProject,
    projectName: () => "Swahili",
    routeWords,
    analyzeWord,
    wsOf: () => ws,
    headwordsOf: async () => ({}),
    mode: () => mode,
    pushDoc: (d) => docs.push(d),
    pushGlosses: (g) => glossBatches.push(g),
    pushStatus: (s) => statuses.push(s),
    applyEdit,
    closeEditor: async () => {},
    setModeConfig: async (next) => {
      mode = next;
    },
    marginLines: 1,
    batchSize: 2,
  });
  return {
    ctrl,
    docs,
    glossBatches,
    statuses,
    analyzed,
    routeWords,
    analyzeWord,
    applyEdit,
    setHasProject: (v: boolean) => {
      hasProject = v;
    },
    setMode: (m: InterlinearMode) => {
      mode = m;
    },
  };
}

describe("InterlinearController", () => {
  it("does not route or spawn engine when no project is open", async () => {
    const h = makeHarness({ hasProject: false });
    await h.ctrl.updateDoc({
      uri: "file:///a.usfm",
      version: 1,
      text: "habari za asubuhi",
      fsPath: "/a.usfm",
    });
    expect(h.routeWords).not.toHaveBeenCalled();
    expect(h.analyzeWord).not.toHaveBeenCalled();
    expect(h.docs.at(-1)).toMatchObject({ hasProject: false, spans: [], version: 1 });
    expect(h.statuses.at(-1)).toEqual({ busy: false, glossed: 0, total: 0 });
  });

  it("prioritizes visible lines and streams batched gloss pushes", async () => {
    const h = makeHarness();
    // 10 lines; visible range defaults to 0..120, so first narrow it via setVisibleLines
    h.ctrl.setVisibleLines(8, 9);
    const text = Array.from(
      { length: 10 },
      (_, i) => `word${i === 8 ? "Eight" : i === 9 ? "Nine" : String.fromCharCode(65 + i)}`,
    ).join("\n");
    await h.ctrl.updateDoc({
      uri: "file:///big.usfm",
      version: 1,
      text,
      fsPath: "/big.usfm",
    });
    expect(h.analyzed.slice(0, 3)).toContain("wordEight");
    expect(h.analyzed.slice(0, 3)).toContain("wordNine");
    expect(h.glossBatches.length).toBeGreaterThanOrEqual(4);
    expect(h.statuses.at(-1)).toEqual({ busy: false, glossed: 10, total: 10 });
  });

  it("rejects stale or out-of-bounds edits without calling applyEdit", async () => {
    const h = makeHarness();
    await h.ctrl.updateDoc({
      uri: "file:///a.usfm",
      version: 5,
      text: "habari",
      fsPath: "/a.usfm",
    });
    expect(await h.ctrl.handleEdit({ version: 4, start: 0, end: 6, text: "salama" })).toBe(false);
    expect(await h.ctrl.handleEdit({ version: 5, start: 0, end: 99, text: "salama" })).toBe(false);
    expect(h.applyEdit).not.toHaveBeenCalled();

    expect(await h.ctrl.handleEdit({ version: 5, start: 0, end: 6, text: "salama" })).toBe(true);
    expect(h.applyEdit).toHaveBeenCalledWith({ version: 5, start: 0, end: 6, text: "salama" });
  });

  it("cancels in-flight batch on invalidate and re-analyzes fresh", async () => {
    const h = makeHarness();
    await h.ctrl.updateDoc({
      uri: "file:///a.usfm",
      version: 1,
      text: "moja mbili",
      fsPath: "/a.usfm",
    });
    expect(h.analyzeWord).toHaveBeenCalledTimes(2);
    const keyMoja = wordKey("swh", "sw", "moja");
    expect(h.glossBatches.some((b) => keyMoja in b.entries)).toBe(true);

    h.analyzeWord.mockClear();
    h.ctrl.invalidate();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(h.analyzeWord).toHaveBeenCalled();
  });

  it("refreshes mode without re-analyzing already glossed words", async () => {
    const h = makeHarness({ mode: "glosses" });
    await h.ctrl.updateDoc({
      uri: "file:///a.usfm",
      version: 1,
      text: "habari",
      fsPath: "/a.usfm",
    });
    h.analyzeWord.mockClear();
    h.setMode("both");
    h.ctrl.refreshMode();
    expect(h.docs.at(-1)?.mode).toBe("both");
    expect(h.analyzeWord).not.toHaveBeenCalled();
  });

  it("re-prioritizes on visible line change when unglossed words appear in the new window", async () => {
    const h = makeHarness();
    let releaseFirst!: () => void;
    const gate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    const calls: string[] = [];
    h.analyzeWord.mockImplementation(async (_p, word, signal) => {
      calls.push(word);
      if (calls.length === 1) await gate;
      if (signal.aborted)
        return { ok: false as const, error: { code: "cancelled", message: "cancelled" } };
      return { ok: true as const, value: parsedWord(word, word, word) };
    });
    h.ctrl.setVisibleLines(0, 0);
    const text = "alpha\nbeta\ngamma\ndelta\nepsilon\nzeta\neta\ntheta";
    const p = h.ctrl.updateDoc({
      uri: "file:///scroll.usfm",
      version: 1,
      text,
      fsPath: "/scroll.usfm",
    });
    // Let routing resolve and first word start
    await Promise.resolve();
    await Promise.resolve();
    h.ctrl.setVisibleLines(6, 7);
    releaseFirst();
    await p;
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toContain("eta");
    expect(calls).toContain("theta");
  });

  it("emits a generation-bumped reset on same-name reload and drops stale pre-reload batches", async () => {
    const h = makeHarness();
    let releaseStale!: () => void;
    const staleGate = new Promise<void>((r) => {
      releaseStale = r;
    });
    let call = 0;
    h.analyzeWord.mockImplementation(async (_p, word) => {
      call++;
      if (call === 1) await staleGate;
      return { ok: true as const, value: parsedWord(word, word, `gen-${call}`) };
    });

    const firstRun = h.ctrl.updateDoc({
      uri: "file:///a.usfm",
      version: 1,
      text: "moja",
      fsPath: "/a.usfm",
    });
    await Promise.resolve();
    await Promise.resolve();
    const preReloadGen = h.ctrl.currentGeneration;

    // Reload same project name while first analysis is still in flight
    h.ctrl.invalidate();
    expect(h.ctrl.currentGeneration).toBe(preReloadGen + 1);
    const resetPush = h.glossBatches.find((b) => b.reset === true);
    expect(resetPush).toEqual({
      generation: preReloadGen + 1,
      version: 1,
      reset: true,
      entries: {},
    });

    // Stale pre-reload promise resolves late; must NOT push under old or new generation
    const pushesAfterReset = h.glossBatches.length;
    releaseStale();
    await firstRun;
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    const postBatches = h.glossBatches.slice(pushesAfterReset);
    expect(postBatches.every((b) => b.generation === preReloadGen + 1)).toBe(true);
  });

  it("does not cache engine errors or count unknown/error words as glossed, and preserves error on refreshMode", async () => {
    const h = makeHarness();
    h.analyzeWord.mockImplementation(async (_p, word) => {
      if (word === "bad") {
        return { ok: false as const, error: { code: "boom", message: "serve died" } };
      }
      if (word === "unk") {
        return {
          ok: true as const,
          value: { ...parsedWord(word, word, word), status: "no-parse", analyses: [] },
        };
      }
      return { ok: true as const, value: parsedWord(word, word, "ok") };
    });

    await h.ctrl.updateDoc({
      uri: "file:///a.usfm",
      version: 1,
      text: "good unk bad",
      fsPath: "/a.usfm",
    });
    // Only "good" is genuinely parsed
    expect(h.statuses.at(-1)).toEqual({
      busy: false,
      glossed: 1,
      total: 3,
      message: "serve died",
    });
    const errorEntry = h.glossBatches
      .flatMap((b) => Object.values(b.entries))
      .find((e) => e.state === "error");
    expect(errorEntry).toMatchObject({ state: "error", error: "serve died" });

    // refreshMode preserves the error message
    h.setMode("both");
    h.ctrl.refreshMode();
    expect(h.statuses.at(-1)).toEqual({
      busy: false,
      glossed: 1,
      total: 3,
      message: "serve died",
    });

    // Re-updating retries the uncached errored word ("bad") but not cached "good"/"unk"
    h.analyzeWord.mockClear();
    await h.ctrl.updateDoc({
      uri: "file:///a.usfm",
      version: 2,
      text: "good unk bad",
      fsPath: "/a.usfm",
    });
    expect(h.analyzeWord.mock.calls.map((c) => c[1])).toEqual(["bad"]);
  });
});

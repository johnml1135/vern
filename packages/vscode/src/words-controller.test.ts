import type { Result, WordClass, WordVerdict, WorkspaceWords } from "@vern/engine";
import { describe, expect, it, vi } from "vitest";
import { knownPercent } from "./format.ts";
import { languageStatus } from "./status.ts";
import {
  ALL_LANGUAGES,
  CLASSIFY_CHUNK,
  coverageMessage,
  filterLabel,
  filterPattern,
  GROUP_ICON,
  groupDescription,
  languageChoices,
  MAX_ENGINE_RESTARTS,
  MESSAGE_LEAD_WIDTH,
  messageLead,
  placesOf,
  ScanInvalidator,
  SharedScan,
  shareLabel,
  visibleLanguages,
  WordsController,
  type WordsDeps,
} from "./words-controller.ts";
import { guardClassify } from "./words-stamps.ts";

const occ = (count: number) => ({ occurrences: [], count, perFile: new Map([["f.md", count]]) });
const scan: WorkspaceWords = {
  groups: [
    {
      project: "swh",
      wordforms: new Map([
        ["kitabu", occ(5)],
        ["nyumba", occ(2)],
        ["kalamu", occ(1)],
        ["livre", occ(3)],
      ]),
    },
    { project: undefined, wordforms: new Map([["bonjour", occ(1)]]) },
  ],
  skipped: [],
  readErrors: [],
  truncated: 0,
  unrouted: new Map(),
  filesRead: new Set(),
  filesOmitted: 0,
};

/** A verdict for a group, as the Words view holds it. */
const vd = (c: WordClass): WordVerdict => ({
  class: c,
  bucket: c === "undecided" ? "non-word" : c,
});

function setup(over: Partial<WordsDeps> = {}) {
  const asked: string[][] = [];
  let scans = 0;
  const deps: WordsDeps = {
    async scan() {
      scans++;
      return { ok: true, value: scan };
    },
    async classify(project, words) {
      if (project === undefined)
        return { ok: true, value: new Map(words.map((w) => [w, vd("other-language")])) };
      asked.push(words);
      const table: Record<string, WordClass> = {
        kitabu: "unknown",
        nyumba: "accepted",
        kalamu: "ignored",
        livre: "other-language",
      };
      return { ok: true, value: new Map(words.map((w) => [w, vd(table[w] ?? "unknown")])) };
    },
    labelOf: (p) => p ?? "No grammar",
    changed: () => {},
    log: () => {},
    ...over,
  };
  return { c: new WordsController(deps), asked, scans: () => scans };
}

const words = (c: WordsController, project: string | undefined, key: string) =>
  c
    .view()
    .languages.find((l) => l.project === project)
    ?.groups.find((g) => g.key === key)
    ?.words.map((w) => w.word);

describe("WordsController", () => {
  it("groups each language's words as Unknown, Accepted, Other language and Ignored, most frequent first", async () => {
    const { c } = setup();
    await c.refresh();
    expect(words(c, "swh", "unknown")).toEqual(["kitabu"]);
    expect(words(c, "swh", "accepted")).toEqual(["nyumba"]);
    expect(words(c, "swh", "other-language")).toEqual(["livre"]);
    expect(words(c, "swh", "ignored")).toEqual(["kalamu"]);
    // Words no grammar covers are another language without a check.
    expect(words(c, undefined, "other-language")).toEqual(["bonjour"]);
    expect(c.view().status).toBe("done");
  });

  it("says what the scan covered, as words and files, from the scan and not from the filter (#220)", async () => {
    const { c } = setup({
      scan: async () => ({
        ok: true,
        value: { ...scan, truncated: 4, filesRead: new Set(["a", "b"]), filesOmitted: 3 },
      }),
    });
    await c.refresh();
    const view = c.view();
    // The fixture's groups hold 5 words; 4 more were cut; 2 of 5 files were read.
    expect(view.coverage).toEqual({
      words: { searched: 5, total: 9 },
      files: { searched: 2, total: 5 },
    });
    expect(
      coverageMessage(view.coverage as NonNullable<typeof view.coverage>, view.truncated),
    ).toBe(
      "Partial: searched 5 of 9 words in 2 of 5 files; raise vern.words.maxWordforms to check more words; raise vern.search.maxFiles or vern.search.maxFileSizeMB to read more files.",
    );
    // A narrow filter leaves the denominator alone.
    await c.setFilter({ pattern: "^k" });
    expect(c.view().coverage).toEqual(view.coverage);
  });

  it("classifies only the words the regex keeps, and does not read the workspace again for a new filter", async () => {
    const { c, asked, scans } = setup();
    await c.refresh();
    asked.length = 0;
    await c.setFilter({ pattern: "^k" });
    expect(asked).toEqual([]); // both k-words were classified already
    expect(words(c, "swh", "unknown")).toEqual(["kitabu"]);
    expect(words(c, "swh", "accepted")).toEqual([]);
    expect(scans()).toBe(1);
  });

  it("checks nothing outside a narrow first filter", async () => {
    const { c, asked } = setup();
    await c.setFilter({ pattern: "^ny" });
    expect(asked).toEqual([["nyumba"]]);
  });

  it("shows an invalid regex as an error and does not throw", async () => {
    const { c } = setup();
    await c.refresh();
    await c.setFilter({ pattern: "(" });
    const v = c.view();
    expect(v.status).toBe("error");
    expect(v.error).toMatch(/\S/);
  });

  it("keeps PanGloss's bucket, rule and evidence on the row (#525)", async () => {
    const evidence = { matched: { matched: "kitabu", charIndex: 0, offset: 0 } };
    const { c } = setup({
      async classify(_p, w) {
        return {
          ok: true,
          value: new Map(
            w.map((x) => [
              x,
              x === "kitabu"
                ? { class: "undecided", bucket: "non-word", ruleId: "policy.urls", evidence }
                : vd("accepted"),
            ]),
          ),
        };
      },
    });
    await c.refresh();
    const row = c
      .view()
      .languages.find((l) => l.project === "swh")
      ?.groups.find((g) => g.key === "undecided")?.words[0];
    expect(row?.word).toBe("kitabu");
    expect(row?.verdict).toMatchObject({ bucket: "non-word", ruleId: "policy.urls", evidence });
  });

  it("cancels the run in flight when the filter changes", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const signals: AbortSignal[] = [];
    const { c } = setup({
      async classify(_p, w, signal): Promise<Result<Map<string, WordVerdict>>> {
        signals.push(signal);
        await gate;
        return { ok: true, value: new Map(w.map((x) => [x, vd("unknown")])) };
      },
    });
    const first = c.setFilter({ pattern: "^k" });
    await new Promise((r) => setTimeout(r, 0));
    const second = c.setFilter({ pattern: "^ny" });
    expect(signals[0]?.aborted).toBe(true);
    release();
    await Promise.all([first, second]);
    expect(c.view().status).toBe("done");
    expect(words(c, "swh", "unknown")).toEqual(["nyumba"]);
  });

  it.each([
    ["changed files loading again", (c: WordsController) => c.load()],
    [
      "a project event or new inputs reading again",
      (c: WordsController) => {
        c.invalidate();
        return c.refresh();
      },
    ],
  ])(
    "resolves a refresh replaced by %s only when the newer run is done (vern#772)",
    async (_, next) => {
      const scanned: (() => void)[] = [];
      const { c } = setup({
        scan: () => new Promise((r) => scanned.push(() => r({ ok: true, value: scan }))),
      });
      const seen = c.refresh().then(() => c.view());
      const second = next(c);
      scanned[0]?.();
      await new Promise((r) => setTimeout(r, 0));
      scanned[1]?.();
      await second;
      const view = await seen;
      expect(view.languages.map((l) => l.label)).toEqual(["swh", "No grammar"]);
      expect(view.status).toBe("done");
    },
  );

  it("reports a failed scan", async () => {
    const lines: string[] = [];
    const { c } = setup({
      scan: async () => ({ ok: false, error: { code: "no_project", message: "pick a project" } }),
      log: (l) => lines.push(l),
    });
    await c.refresh();
    expect(c.view()).toMatchObject({ status: "error", error: "pick a project" });
    expect(lines).toHaveLength(1);
  });

  it("classifies in chunks, shows each as it finishes, and stops between chunks when cancelled", async () => {
    const many = new Map(
      Array.from({ length: CLASSIFY_CHUNK * 2 + 1 }, (_, i) => [`w${i}`, occ(1)] as const),
    );
    const big: WorkspaceWords = { ...scan, groups: [{ project: "swh", wordforms: many }] };
    const sizes: number[] = [];
    let shownAfterFirst = -1;
    let c!: WordsController;
    const { c: made } = setup({
      scan: async () => ({ ok: true, value: big }),
      async classify(_p, w) {
        sizes.push(w.length);
        if (sizes.length === 2)
          shownAfterFirst =
            c.view().languages[0]?.groups.find((g) => g.key === "unknown")?.words.length ?? 0;
        return { ok: true, value: new Map(w.map((x) => [x, vd("unknown")])) };
      },
    });
    c = made;
    await c.refresh();
    expect(sizes).toEqual([CLASSIFY_CHUNK, CLASSIFY_CHUNK, 1]);
    expect(shownAfterFirst).toBe(CLASSIFY_CHUNK);

    const calls: number[] = [];
    const run2 = setup({
      scan: async () => ({ ok: true, value: big }),
      async classify(_p, w, signal) {
        calls.push(w.length);
        run2.c.dispose();
        expect(signal.aborted).toBe(true);
        return { ok: true, value: new Map(w.map((x) => [x, vd("unknown")])) };
      },
    });
    await run2.c.refresh();
    expect(calls).toEqual([CLASSIFY_CHUNK]);
  });

  it("reads only the ignored word's class again, without a rescan", async () => {
    const { c, asked, scans } = setup();
    await c.refresh();
    asked.length = 0;
    await c.reclassify("kitabu");
    expect(asked).toEqual([["kitabu"]]);
    expect(scans()).toBe(1);
  });

  it("reclassifies a batch of changed words in one pass, without a rescan (#570)", async () => {
    const { c, asked, scans } = setup();
    await c.refresh();
    asked.length = 0;
    await c.reclassify(["kitabu", "nyumba"]);
    expect(asked).toHaveLength(1);
    expect([...(asked[0] ?? [])].sort()).toEqual(["kitabu", "nyumba"]);
    expect(scans()).toBe(1);
  });

  it("ignores reclassify when there is no scan yet or while a fresh scan is in flight (#570)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { c, asked } = setup({
      scan: async (signal) => {
        await gate;
        return signal.aborted
          ? { ok: false, error: { code: "cancelled", message: "cancelled" } }
          : { ok: true, value: scan };
      },
    });
    await c.reclassify("kitabu");
    expect(c.view().status).toBe("idle");
    const refreshing = c.refresh();
    await c.reclassify(["kitabu", "nyumba"]);
    release();
    await refreshing;
    expect(c.view().status).toBe("done");
    expect(words(c, "swh", "unknown")).toEqual(["kitabu"]);
    expect(asked).toHaveLength(1);
  });
});

describe("SharedScan", () => {
  it("lets the Words view and the Root finder share one scan, and reads again on Refresh or reset", async () => {
    const shared = new SharedScan();
    let reads = 0;
    const read = async (): Promise<Result<WorkspaceWords>> => {
      reads++;
      return { ok: true, value: scan };
    };
    const a = setup({ scan: (signal, fresh) => shared.get(read, signal, fresh) });
    const b = setup({ scan: (signal, fresh) => shared.get(read, signal, fresh) });
    await Promise.all([a.c.setFilter({ pattern: "" }), b.c.setFilter({ pattern: "^k" })]);
    await b.c.setFilter({ pattern: "" });
    expect(reads).toBe(1);
    await a.c.refresh();
    expect(reads).toBe(2);
    shared.reset();
    await b.c.refresh();
    expect(reads).toBe(3);
  });

  it("a caller's abort stops its wait, not the read the others use", async () => {
    const shared = new SharedScan();
    let release: (() => void) | undefined;
    const read = () =>
      new Promise<Result<WorkspaceWords>>((resolve) => {
        release = () => resolve({ ok: true, value: scan });
      });
    const first = new AbortController();
    const waiting = shared.get(read, first.signal, false);
    const other = shared.get(read, new AbortController().signal, false);
    first.abort();
    expect(await waiting).toMatchObject({ ok: false, error: { code: "cancelled" } });
    release?.();
    expect((await other).ok).toBe(true);
  });
});

describe("SharedScan after Refresh and edits", () => {
  it("a Refresh during another view's wait moves that wait to the new scan, not to a cancel", async () => {
    const shared = new SharedScan();
    const releases: (() => void)[] = [];
    const read = (signal: AbortSignal) =>
      new Promise<Result<WorkspaceWords>>((resolve) => {
        releases.push(() =>
          resolve(
            signal.aborted
              ? { ok: false, error: { code: "cancelled", message: "word scan cancelled" } }
              : { ok: true, value: scan },
          ),
        );
      });
    const waiting = shared.get(read, new AbortController().signal, false); // the Root finder
    const refreshed = shared.get(read, new AbortController().signal, true); // Words Refresh
    releases[0]?.(); // the dropped read ends cancelled
    await Promise.resolve();
    releases[1]?.();
    expect((await refreshed).ok).toBe(true);
    expect((await waiting).ok).toBe(true);
    expect(releases).toHaveLength(2);
  });

  it("its own abort is still a cancel, and a failed read is not retried", async () => {
    const shared = new SharedScan();
    const ctl = new AbortController();
    const waiting = shared.get(() => new Promise(() => {}), ctl.signal, false);
    ctl.abort();
    expect(await waiting).toMatchObject({ ok: false, error: { code: "cancelled" } });
    let reads = 0;
    const failing = new SharedScan();
    const r = await failing.get(
      async () => {
        reads++;
        return { ok: false, error: { code: "boom", message: "x" } };
      },
      new AbortController().signal,
      false,
    );
    expect(r).toMatchObject({ ok: false, error: { code: "boom" } });
    expect(reads).toBe(1);
  });

  it("records when the scan finished and bumps its generation on reset", async () => {
    const at = new Date("2026-12-09T10:00:00Z");
    const shared = new SharedScan(() => at);
    expect(shared.timeOf(scan)).toBeUndefined();
    const r = await shared.get(
      async () => ({ ok: true, value: { ...scan } }),
      new AbortController().signal,
      false,
    );
    expect(r.ok && shared.timeOf(r.value)).toBe(at);
    const gen = shared.generation;
    shared.reset();
    expect(shared.generation).toBe(gen + 1);
  });

  it("a controller holding a scan of an older generation reads again at its next filter", async () => {
    const shared = new SharedScan();
    let reads = 0;
    const read = async (): Promise<Result<WorkspaceWords>> => {
      reads++;
      return { ok: true, value: scan };
    };
    const { c } = setup({
      scan: (signal, fresh) => shared.get(read, signal, fresh),
      generation: () => shared.generation,
    });
    await c.setFilter({ pattern: "" });
    await c.setFilter({ pattern: "^k" });
    expect(reads).toBe(1);
    shared.reset(); // a file was saved
    await c.setFilter({ pattern: "" });
    expect(reads).toBe(2);
  });
});

describe("SharedScan patch and in-flight reads", () => {
  it("patches the scan in hand: waiters get the patched scan, the update sees the old one, the generation moves", async () => {
    const shared = new SharedScan();
    const sig = new AbortController().signal;
    await shared.get(async () => ({ ok: true, value: scan }), sig, false);
    const gen = shared.generation;
    const patched = { ...scan, truncated: 9 };
    let saw: WorkspaceWords | undefined;
    expect(
      shared.patch(
        async (base) => {
          saw = base;
          return { ok: true, value: patched };
        },
        async () => ({ ok: true, value: scan }),
      ),
    ).toBe(true);
    expect(shared.generation).toBe(gen + 1);
    const r = await shared.get(async () => ({ ok: true, value: scan }), sig, false);
    expect(saw).toBe(scan);
    expect(r.ok && r.value.truncated).toBe(9);
  });

  it("reads everything when the patch fails, and has nothing to patch before a first scan", async () => {
    const shared = new SharedScan();
    expect(
      shared.patch(
        async () => ({ ok: true, value: scan }),
        async () => ({ ok: true, value: scan }),
      ),
    ).toBe(false);
    const sig = new AbortController().signal;
    await shared.get(async () => ({ ok: true, value: scan }), sig, false);
    const full = { ...scan, truncated: 4 };
    shared.patch(
      async () => ({ ok: false, error: { code: "boom", message: "x" } }),
      async () => ({ ok: true, value: full }),
    );
    const r = await shared.get(async () => ({ ok: true, value: scan }), sig, false);
    expect(r.ok && r.value).toBe(full);
  });

  it("a reset aborts every patch stacked on the one in flight, so none writes after the full read starts", async () => {
    const shared = new SharedScan();
    const sig = new AbortController().signal;
    await shared.get(async () => ({ ok: true, value: scan }), sig, false);
    const signals: AbortSignal[] = [];
    let release: (() => void) | undefined;
    const gate = new Promise<void>((res) => {
      release = res;
    });
    shared.patch(
      async (_b, s) => {
        signals.push(s);
        await gate;
        return { ok: true, value: scan };
      },
      async () => ({ ok: true, value: scan }),
    );
    shared.patch(
      async (_b, s) => {
        signals.push(s);
        return { ok: true, value: scan };
      },
      async () => ({ ok: true, value: scan }),
    );
    await new Promise((r) => setTimeout(r, 0)); // the first update is running
    shared.reset(); // a full read starts
    release?.();
    await new Promise((r) => setTimeout(r, 0)); // the stacked update runs after the first
    expect(signals).toHaveLength(2);
    expect(signals.every((s) => s.aborted)).toBe(true);
  });

  it("a read still in flight when files change is stale on arrival: its waiters get a new read, and a controller stamps the generation it asked at", async () => {
    const shared = new SharedScan();
    const stale = { ...scan, truncated: 1 };
    const fresh = { ...scan, truncated: 2 };
    let resolveOld: ((r: Result<WorkspaceWords>) => void) | undefined;
    let reads = 0;
    const read = () => {
      reads++;
      return reads === 1
        ? new Promise<Result<WorkspaceWords>>((res) => {
            resolveOld = res;
          })
        : Promise.resolve<Result<WorkspaceWords>>({ ok: true, value: fresh });
    };
    const { c } = setup({
      scan: (signal, f) => shared.get(read, signal, f),
      generation: () => shared.generation,
    });
    const first = c.setFilter({ pattern: "" });
    await Promise.resolve();
    shared.reset(); // a file was saved while the read ran
    resolveOld?.({ ok: true, value: stale }); // a read that finished before noticing the abort
    await first;
    expect(c.view().truncated).toBe(2);
    expect(reads).toBe(2);
  });

  it("reports inFlight while a read or patch is running, and false once settled, failed, rejected, or reset", async () => {
    const settled: boolean[] = [];
    const shared = new SharedScan(undefined, (ok) => settled.push(ok));
    expect(shared.inFlight).toBe(false);
    let releaseRead: ((r: Result<WorkspaceWords>) => void) | undefined;
    const p1 = shared.get(
      () =>
        new Promise((res) => {
          releaseRead = res;
        }),
      new AbortController().signal,
      false,
    );
    expect(shared.inFlight).toBe(true);
    releaseRead?.({ ok: true, value: scan });
    await p1;
    expect(shared.inFlight).toBe(false);
    expect(settled).toEqual([true]);

    let releasePatch: ((r: Result<WorkspaceWords>) => void) | undefined;
    shared.patch(
      () =>
        new Promise((res) => {
          releasePatch = res;
        }),
      async () => ({ ok: true, value: scan }),
    );
    expect(shared.inFlight).toBe(true);
    shared.reset();
    expect(shared.inFlight).toBe(false);
    expect(settled).toEqual([true, false]);
    releasePatch?.({ ok: true, value: scan });
    await Promise.resolve();
    expect(shared.inFlight).toBe(false);
    expect(settled).toEqual([true, false]);

    // { ok: false } result resets inFlight to false and notifies onSettled(false).
    const failed = await shared.get(
      async () => ({ ok: false, error: { code: "boom", message: "failed" } }),
      new AbortController().signal,
      false,
    );
    expect(failed.ok).toBe(false);
    expect(shared.inFlight).toBe(false);
    expect(settled).toEqual([true, false, false]);

    // Rejected promise resets inFlight to false and notifies onSettled(false).
    await expect(
      shared.get(
        async () => {
          throw new Error("boom");
        },
        new AbortController().signal,
        false,
      ),
    ).rejects.toThrow("boom");
    expect(shared.inFlight).toBe(false);
    expect(settled).toEqual([true, false, false, false]);
  });
});

describe("ScanInvalidator", () => {
  it("drops the scan once, a quiet moment after a save of a file it read, and ignores other files", () => {
    vi.useFakeTimers();
    try {
      const invalidate = vi.fn();
      const inv = new ScanInvalidator({
        known: () => ["/ws/texts/a.md", "/ws/b.md"],
        invalidate,
        delayMs: 500,
      });
      inv.touch(["/ws/elsewhere.md"]);
      vi.advanceTimersByTime(1000);
      expect(invalidate).not.toHaveBeenCalled();
      inv.touch(["/ws/b.md"]);
      vi.advanceTimersByTime(300);
      inv.touch(["/ws/texts"]); // a renamed or deleted folder stands for what is under it
      vi.advanceTimersByTime(499);
      expect(invalidate).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(invalidate).toHaveBeenCalledTimes(1);
      // What was touched is handed over once, as the files of the scan (a folder expanded), then forgotten.
      expect([...(invalidate.mock.calls[0]?.[0] ?? [])].sort()).toEqual([
        "/ws/b.md",
        "/ws/texts/a.md",
      ]);
      expect(invalidate.mock.calls[0]?.[1]).toBe(false);
      inv.created("/ws/new.md");
      vi.advanceTimersByTime(500);
      expect(invalidate).toHaveBeenCalledTimes(2);
      expect([...(invalidate.mock.calls[1]?.[0] ?? [])]).toEqual(["/ws/new.md"]);
      inv.everything();
      vi.advanceTimersByTime(500);
      expect(invalidate.mock.calls[2]?.[1]).toBe(true);
      inv.created("/ws/x.md");
      inv.dispose();
      vi.advanceTimersByTime(1000);
      expect(invalidate).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Words tree items", () => {
  it("gives each group its codicon and a words-and-tokens count", () => {
    expect(GROUP_ICON).toEqual({
      unknown: "warning",
      accepted: "check",
      "other-language": "globe",
      ignored: "circle-slash",
      undecided: "circle-outline",
    });
    expect(groupDescription({ words: [{ word: "a", count: 1 }], tokens: 1 })).toBe(
      "1 word, 1 token",
    );
    expect(groupDescription({ words: [], tokens: 0 })).toBe("0 words, 0 tokens");
    expect(
      groupDescription({
        words: [
          { word: "a", count: 3 },
          { word: "b", count: 1 },
        ],
        tokens: 4,
      }),
    ).toBe("2 words, 4 tokens");
    // #557: concise per-reason counts on the group row when unfiltered.
    expect(
      groupDescription({
        key: "accepted",
        words: [{ word: "a", count: 1 }],
        tokens: 1,
        buckets: [{ label: "accepted", words: 1, tokens: 1 }],
      }),
    ).toBe("1 word, 1 token");
    expect(
      groupDescription({
        key: "unknown",
        words: [
          { word: "a", count: 2 },
          { word: "b", count: 1 },
        ],
        tokens: 3,
        buckets: [
          { label: "unknown", words: 5, tokens: 12 },
          { label: "characters the grammar lacks", words: 3, tokens: 4 },
          { label: "close to a known word", words: 1, tokens: 1 },
        ],
      }),
    ).toBe("2 words, 3 tokens \u00b7 Unknown 5, Characters the grammar lacks 3, +1 more");
    expect(
      groupDescription({
        key: "other-language",
        words: [{ word: "a", count: 2 }],
        tokens: 2,
        buckets: [{ label: "another script", words: 2, tokens: 6 }],
      }),
    ).toBe("1 word, 2 tokens \u00b7 Another script 2");
    expect(
      groupDescription(
        {
          key: "unknown",
          words: [{ word: "a", count: 1 }],
          tokens: 1,
          buckets: [
            { label: "unknown", words: 5, tokens: 12 },
            { label: "characters the grammar lacks", words: 3, tokens: 4 },
          ],
        },
        { reasonFiltered: true },
      ),
    ).toBe("1 word, 1 token");
  });
});

describe("Words filter", () => {
  it("passes a regular expression through and escapes a plain text", () => {
    expect(filterPattern({ text: "^ta", regex: true, matchCase: false })).toEqual({
      pattern: "^ta",
      caseInsensitive: true,
    });
    expect(filterPattern({ text: "a.b(", regex: false, matchCase: true })).toEqual({
      pattern: "a\\.b\\(",
      caseInsensitive: false,
    });
    expect(filterPattern({ text: "", regex: false, matchCase: true }).pattern).toBe("");
  });

  it("names the active filter for the message line, nothing when there is none", () => {
    expect(filterLabel({ text: "", regex: true, matchCase: false })).toBeUndefined();
    expect(filterLabel({ text: "^ta", regex: true, matchCase: false })).toBe("/^ta/ (ignore case)");
    expect(filterLabel({ text: "ta", regex: false, matchCase: true })).toBe('"ta"');
  });
});

describe("the Words message lead (#378)", () => {
  it("joins the share, the language and the filter, each once, in that order; nothing when none", () => {
    expect(messageLead("28% known", "Tamil", "/^k/ (ignore case)")).toBe(
      "28% known \u00b7 Tamil \u00b7 /^k/ (ignore case)",
    );
    expect(messageLead("28% known", undefined, undefined)).toBe("28% known");
    expect(messageLead(undefined, "Tamil", undefined)).toBe("Tamil");
    expect(messageLead(undefined, undefined, undefined)).toBeUndefined();
  });

  it("stays within the width that fits at the default side bar for the longest usual lead", () => {
    const lead = messageLead(
      shareLabel({ status: "done", share: { known: 99, unknown: 1 } }, false),
      "Swahili (Kiswahili)",
      filterLabel({ text: "^ta.*", regex: true, matchCase: false }),
    );
    expect(lead?.length).toBeLessThanOrEqual(MESSAGE_LEAD_WIDTH);
  });
});

describe("Words language picker", () => {
  const langs = [
    { project: "swh", label: "Swahili", groups: [] },
    { project: undefined, label: "No grammar", groups: [] },
  ];
  it("lists all languages first and marks the current one", () => {
    const items = languageChoices(langs, "swh");
    expect(items.map((i) => i.label)).toEqual(["All languages", "Swahili", "No grammar"]);
    expect(items.filter((i) => i.picked).map((i) => i.label)).toEqual(["Swahili"]);
    expect(languageChoices(langs, ALL_LANGUAGES)[0]?.picked).toBe(true);
  });
  it("narrows the view to the chosen language and says so", () => {
    expect(visibleLanguages(langs, ALL_LANGUAGES)).toHaveLength(2);
    expect(visibleLanguages(langs, "swh").map((l) => l.label)).toEqual(["Swahili"]);
    // A language that is gone shows everything rather than nothing.
    expect(visibleLanguages(langs, "xx")).toHaveLength(2);
  });
});

describe("folder unknown words (#280)", () => {
  const o = (path: string, line: number) => ({ path, line, column: 2, start: 0, end: 3 });

  it("gives each word its tokens and the number of files it is in", async () => {
    const wordforms = new Map([
      [
        "kitabu",
        {
          occurrences: [o("a.md", 4)],
          count: 5,
          perFile: new Map([
            ["a.md", 3],
            ["b.md", 2],
          ]),
        },
      ],
    ]);
    const { c } = setup({
      scan: async () => ({ ok: true, value: { ...scan, groups: [{ project: "swh", wordforms }] } }),
    });
    await c.refresh();
    const row = c.view().languages[0]?.groups.find((g) => g.key === "unknown")?.words[0];
    expect(row).toMatchObject({ word: "kitabu", count: 5, files: 2 });
  });

  it("lists a word's places one file at a time, most tokens first, with file:line where kept", () => {
    const places = placesOf({
      occurrences: [o("b.md", 9), o("b.md", 12), o("a.md", 0)],
      count: 6,
      perFile: new Map([
        ["a.md", 1],
        ["b.md", 3],
        ["c.md", 2],
      ]),
    });
    expect(places.map((p) => [p.path, p.line, p.count])).toEqual([
      ["b.md", 9, 3],
      ["c.md", undefined, 2],
      ["a.md", 0, 1],
    ]);
  });
});

describe("the known share of the Words message line (#354)", () => {
  it("counts the occurrences of Accepted and Unknown words over every language, whatever the filter", async () => {
    const { c } = setup();
    await c.refresh();
    // kitabu is unknown (5), nyumba accepted (2); kalamu ignored, livre and bonjour another language: left out.
    expect(c.view().share).toEqual({ known: 2, unknown: 5 });
    await c.setFilter({ pattern: "^k" });
    expect(c.view().share).toEqual({ known: 2, unknown: 5 });
  });

  it("rounds down, so 100% only ever means every word", () => {
    const view = (known: number, unknown: number) => ({
      status: "done" as const,
      share: { known, unknown },
    });
    expect(shareLabel(view(2, 5), false)).toBe("28% known");
    expect(shareLabel(view(999, 1), false)).toBe("99% known");
    expect(shareLabel(view(7, 0), false)).toBe("100% known");
  });

  it("reads 99.6% as 99% in the folder's message line and in the file's language item, from one helper", () => {
    expect(knownPercent(996, 4)).toBe(99);
    expect(shareLabel({ status: "done", share: { known: 996, unknown: 4 } }, false)).toBe(
      "99% known",
    );
    const item = languageStatus(
      { primary: "ta", shares: [{ language: "ta", share: 1, chars: 9, spans: 9 }] } as never,
      { basis: "accepted", words: { known: 996, unknown: 4 } },
    );
    expect(item?.text).toContain("99% of words known");
  });

  it("gives no percent before the words are checked, with nothing to count, or when spell check is off", () => {
    const share = { known: 2, unknown: 5 };
    expect(shareLabel({ status: "idle" }, false)).toBeUndefined();
    expect(shareLabel({ status: "scanning", share }, false)).toBeUndefined();
    expect(shareLabel({ status: "checking", share }, false)).toBeUndefined();
    expect(shareLabel({ status: "done", share: { known: 0, unknown: 0 } }, false)).toBeUndefined();
    expect(shareLabel({ status: "done", share }, true)).toBe("spell check is off");
  });

  it("names a share over a cut scan partial, N of M words", async () => {
    const { c } = setup({
      scan: async () => ({ ok: true, value: { ...scan, truncated: 4 } }),
    });
    await c.refresh();
    expect(shareLabel(c.view(), false)).toBe("Partial: 28% known, 5 of 9 words");
  });
});

describe("guardClassify: classes do not outlive the PanGloss inputs (#524)", () => {
  /** A controller whose classify answers under a stamp the test moves, restarted by the guard as the Words view does. */
  function guarded() {
    let stamp = "a";
    const asked: string[][] = [];
    let controller: WordsController;
    const g = guardClassify(
      async (project, words) => {
        if (project !== undefined) asked.push(words);
        return {
          ok: true,
          value: {
            classes: new Map(words.map((w) => [w, vd("unknown")])),
            inputsStamp: stamp,
          },
        };
      },
      () => {
        controller.invalidate();
        void controller.refresh();
      },
    );
    controller = new WordsController({
      async scan() {
        return { ok: true, value: scan };
      },
      classify: g.classify,
      labelOf: (p) => p ?? "No grammar",
      changed: () => {},
      log: () => {},
    });
    return { controller, asked, g, move: (s: string) => (stamp = s) };
  }
  const flush = () => new Promise((r) => setTimeout(r, 20));

  it("reads again from nothing when the stamp moves between two runs", async () => {
    const t = guarded();
    await t.controller.refresh();
    expect(t.asked.flat().sort()).toEqual(["kalamu", "kitabu", "livre", "nyumba"]);
    // A word list or policy changed: the next run (a filter change classifies only pending words) sees a new stamp.
    t.move("b");
    t.asked.length = 0;
    await t.controller.setFilter({ pattern: "^k" });
    await flush();
    await t.controller.refresh();
    await flush();
    // The first chunk under the new stamp found the held classes stale: "kitabu" and "kalamu" were read again.
    expect(t.asked.flat().filter((w) => w === "kitabu").length).toBeGreaterThanOrEqual(2);
  });

  it("restarts when the stamp moves between two chunks of one run", async () => {
    const many = Array.from({ length: CLASSIFY_CHUNK + 5 }, (_, i) => [`w${i}`, occ(1)] as const);
    let chunks = 0;
    let controller: WordsController;
    const g = guardClassify(
      async (_project, words) => {
        chunks++;
        return {
          ok: true,
          value: {
            classes: new Map(words.map((w) => [w, vd("unknown")])),
            inputsStamp: chunks === 1 ? "a" : "b",
          },
        };
      },
      () => {
        controller.invalidate();
        void controller.refresh();
      },
    );
    controller = new WordsController({
      async scan() {
        return {
          ok: true,
          value: { ...scan, groups: [{ project: "swh", wordforms: new Map(many) }] },
        };
      },
      classify: g.classify,
      labelOf: (p) => p ?? "x",
      changed: () => {},
      log: () => {},
    });
    await controller.refresh();
    await flush();
    // Chunk 1 under "a", chunk 2 under "b": the run restarted, so more than the two chunks were asked.
    expect(chunks).toBeGreaterThan(2);
  });

  it("adopts the next stamp without a restart after forget (one word added to a list)", async () => {
    const t = guarded();
    await t.controller.refresh();
    t.g.forget();
    t.move("b");
    t.asked.length = 0;
    await t.controller.setFilter({ pattern: "^k" });
    await flush();
    expect(t.asked.flat().sort()).toEqual([]);
  });
});

describe("WordsController when PanGloss is stopped under a run (#627)", () => {
  const stop = (code: string) => ({ ok: false as const, error: { code, message: code } });
  const unknown = (words: string[]) => ({
    ok: true as const,
    value: new Map(words.map((w) => [w, vd("unknown")])),
  });
  /** `answers` says what each classify call of the `swh` words gets; the calls past it are answered. */
  function stopping(answers: (string | undefined)[], restarts = true) {
    let epoch = 0;
    const asked: string[] = [];
    const s = setup({
      engine: { epoch: () => epoch, settled: async () => {} },
      async classify(project, words) {
        if (project === undefined) return unknown(words);
        asked.push(project);
        const code = answers[asked.length - 1];
        if (!code) return unknown(words);
        if (restarts) epoch++;
        return stop(code);
      },
    });
    return { ...s, asked };
  }

  for (const code of ["cancelled", "disposed"])
    it(`checks the words again after a ${code} answer it did not ask for`, async () => {
      const { c, asked } = stopping([code]);
      await c.refresh();
      expect(asked).toHaveLength(2);
      expect(c.view().status).toBe("done");
      expect(c.view().error).toBeUndefined();
    });

  it("reads the words again when the read was stopped", async () => {
    let reads = 0;
    const { c } = setup({
      scan: async () => (++reads === 1 ? stop("disposed") : { ok: true, value: scan }),
    });
    await c.refresh();
    expect(reads).toBe(2);
    expect(c.view().status).toBe("done");
  });

  it("does not start again after its own run was cancelled", async () => {
    let calls = 0;
    const s = setup({
      async classify() {
        calls++;
        s.c.invalidate();
        return stop("cancelled");
      },
    });
    await s.c.refresh();
    expect(calls).toBe(1);
    expect(s.c.view().status).toBe("idle");
  });

  it("gives up with a message when PanGloss keeps being stopped", async () => {
    const { c, asked } = stopping(Array(100).fill("disposed"), false);
    await c.refresh();
    expect(asked).toHaveLength(MAX_ENGINE_RESTARTS + 1);
    expect(c.view().status).toBe("error");
    expect(c.view().errorCode).toBe("engine_restarting");
  });

  it("keeps the classes read so far only while PanGloss was not restarted", async () => {
    for (const restarted of [false, true]) {
      const two: WorkspaceWords = {
        ...scan,
        groups: [
          { project: "swh", wordforms: new Map([["kitabu", occ(1)]]) },
          { project: "tam", wordforms: new Map([["maram", occ(1)]]) },
        ],
      };
      let epoch = 0;
      const asked: (string | undefined)[] = [];
      const { c } = setup({
        scan: async () => ({ ok: true, value: two }),
        engine: { epoch: () => epoch, settled: async () => {} },
        async classify(project, words) {
          asked.push(project);
          if (asked.length !== 2) return unknown(words);
          if (restarted) epoch++;
          return stop("cancelled");
        },
      });
      await c.refresh();
      expect(asked).toEqual(restarted ? ["swh", "tam", "swh", "tam"] : ["swh", "tam", "tam"]);
      expect(c.view().status).toBe("done");
    }
  });
});

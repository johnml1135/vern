import type { Result, WordClass, WorkspaceWords } from "@vern/engine";
import { describe, expect, it } from "vitest";
import { CLASSIFY_CHUNK, SharedScan, WordsController, type WordsDeps } from "./words-controller.ts";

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
};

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
        return { ok: true, value: new Map(words.map((w) => [w, "other-language" as const])) };
      asked.push(words);
      const table: Record<string, WordClass> = {
        kitabu: "unknown",
        nyumba: "accepted",
        kalamu: "ignored",
        livre: "other-language",
      };
      return { ok: true, value: new Map(words.map((w) => [w, table[w] ?? "unknown"])) };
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

  it("cancels the run in flight when the filter changes", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const signals: AbortSignal[] = [];
    const { c } = setup({
      async classify(_p, w, signal): Promise<Result<Map<string, WordClass>>> {
        signals.push(signal);
        await gate;
        return { ok: true, value: new Map(w.map((x) => [x, "unknown" as const])) };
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
        return { ok: true, value: new Map(w.map((x) => [x, "unknown" as const])) };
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
        return { ok: true, value: new Map(w.map((x) => [x, "unknown" as const])) };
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

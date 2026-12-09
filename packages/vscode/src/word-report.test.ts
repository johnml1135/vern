import type { Result, WordClass, WorkspaceWords } from "@vern/engine";
import { describe, expect, it } from "vitest";
import { generateWordReport, inScope, type ReportScope, scopeLabel } from "./word-report.ts";
import { WordsController, type WordsDeps } from "./words-controller.ts";

const occ = (path: string, lines: number[]) => ({
  occurrences: lines.map((line) => ({ path, line, column: 0, start: 0, end: 1 })),
  count: lines.length,
});
const scan: WorkspaceWords = {
  groups: [
    {
      project: "swh",
      wordforms: new Map([
        ["kitabu", occ("a.md", [0, 1, 2])],
        ["kitbau", occ("b.md", [4])],
      ]),
    },
  ],
  skipped: ["pic.png"],
  readErrors: [],
  truncated: 0,
  unrouted: new Map(),
};

function controllerFor(over: Partial<WordsDeps> = {}) {
  return (changed: () => void) =>
    new WordsController({
      async scan() {
        return { ok: true, value: scan };
      },
      async classify(_p, words) {
        const t: Record<string, WordClass> = { kitabu: "accepted", kitbau: "unknown" };
        return { ok: true, value: new Map(words.map((w) => [w, t[w] ?? "unknown"])) };
      },
      labelOf: () => "Swahili",
      changed,
      log: () => {},
      ...over,
    });
}

describe("inScope", () => {
  const folder: ReportScope = { kind: "folder", fsPath: "/ws/texts" };
  it("takes everything for the workspace, the one file for a file, and a folder's descendants only", () => {
    expect(inScope({ kind: "workspace" }, "/anywhere/x.md")).toBe(true);
    expect(inScope({ kind: "file", fsPath: "/ws/a.md" }, "/ws/a.md")).toBe(true);
    expect(inScope({ kind: "file", fsPath: "/ws/a.md" }, "/ws/a.md.bak")).toBe(false);
    expect(inScope(folder, "/ws/texts/a.md")).toBe(true);
    expect(inScope(folder, "/ws/texts/deep/a.md")).toBe(true);
    // A sibling that shares the folder's name as a prefix is not inside it.
    expect(inScope(folder, "/ws/texts-old/a.md")).toBe(false);
    expect(inScope(folder, "/ws/other.md")).toBe(false);
    expect(inScope(folder, "/ws/texts")).toBe(false);
  });
  it("names the scope in the title", () => {
    expect(scopeLabel({ kind: "workspace" })).toBe("workspace");
    expect(scopeLabel(folder, (p) => p.replace("/ws/", ""))).toBe("folder texts");
  });
});

describe("generateWordReport", () => {
  const base = { scope: "workspace", signal: new AbortController().signal };

  it("writes the report over the Words pipeline: classes, places, skipped files", async () => {
    const r = await generateWordReport({ ...base, controllerFor: controllerFor() });
    const text = r.ok ? r.value : "";
    expect(text).toContain("Primary language: Swahili (100% of accepted tokens)");
    expect(text).toContain("| a.md | 3 | 3 | 0 | 0 | 0 | 0 |");
    expect(text).toContain("- `kitbau` (1): b.md:5");
    expect(text).toContain("Skipped, no extractor or unreadable: pic.png");
  });

  it("returns the scan's error as a value when check is unavailable", async () => {
    const r = await generateWordReport({
      ...base,
      controllerFor: controllerFor({
        async classify() {
          return {
            ok: false,
            error: { code: "unsupported_op", message: "this PanGloss has no check" },
          };
        },
      }),
    });
    expect(r).toEqual({
      ok: false,
      error: { code: "words_failed", message: "this PanGloss has no check" },
    });
  });

  it("reports progress as words are checked", async () => {
    const seen: string[] = [];
    await generateWordReport({
      ...base,
      controllerFor: controllerFor(),
      onProgress: (v) => seen.push(`${v.status} ${v.checked}/${v.toCheck}`),
    });
    expect(seen).toContain("checking 2/2");
  });

  it("is cancellable: a cancel while checking gives a report marked incomplete with what was checked", async () => {
    const ctl = new AbortController();
    const r = await generateWordReport({
      scope: "workspace",
      signal: ctl.signal,
      controllerFor: controllerFor({
        async classify(_p, _words, signal): Promise<Result<Map<string, WordClass>>> {
          ctl.abort();
          await new Promise((res) => setTimeout(res, 0));
          return signal.aborted
            ? { ok: false, error: { code: "cancelled", message: "stopped" } }
            : { ok: true, value: new Map() };
        },
      }),
    });
    expect(r.ok && r.value).toContain("> Incomplete: cancelled after 0 of 2 words were checked");
  });

  it("is cancellable while reading files: the result is a cancelled error, not a report", async () => {
    const ctl = new AbortController();
    const r = await generateWordReport({
      scope: "workspace",
      signal: ctl.signal,
      controllerFor: controllerFor({
        async scan(signal) {
          ctl.abort();
          await new Promise((res) => setTimeout(res, 0));
          return signal.aborted
            ? { ok: false, error: { code: "cancelled", message: "word scan cancelled" } }
            : { ok: true, value: scan };
        },
      }),
    });
    expect(r).toEqual({
      ok: false,
      error: { code: "cancelled", message: "word report cancelled" },
    });
  });

  it("adds the morpheme section only when a morpheme is given, and never runs the search otherwise", async () => {
    let ran = 0;
    const without = await generateWordReport({ ...base, controllerFor: controllerFor() });
    expect(without.ok && without.value).not.toContain("morpheme");
    const withM = await generateWordReport({
      ...base,
      controllerFor: controllerFor(),
      morpheme: {
        query: "PL",
        async run() {
          ran++;
          return { ok: true, value: { confirmed: [{ word: "vitabu", count: 2 }], maybe: 0 } };
        },
      },
    });
    expect(ran).toBe(1);
    expect(withM.ok && withM.value).toContain("- `vitabu` (2)");
  });

  it("turns a morpheme search that cannot run into a skipped section and keeps the rest", async () => {
    const r = await generateWordReport({
      ...base,
      controllerFor: controllerFor(),
      morpheme: {
        query: "PL",
        async run() {
          return {
            ok: false,
            error: { code: "unsupported_op", message: "this PanGloss has no screen" },
          };
        },
      },
    });
    const text = r.ok ? r.value : "";
    expect(text).toContain("Skipped: this PanGloss has no screen");
    expect(text).toContain("## Unknown words");
  });
});

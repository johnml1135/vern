import { languageBreakdown } from "@vern/engine";
import { describe, expect, it } from "vitest";
import type { GrammarChange } from "./grammar-change.ts";
import {
  chooseRefused,
  grammarChangeStatus,
  languageStatus,
  refusedFile,
  refusedLocationOf,
  statusView,
} from "./status.ts";

describe("statusView lexicon notices", () => {
  it("marks the status bar and names the refusal in the tooltip", () => {
    const v = statusView([], "/p/Demo/Demo.fwdata", [
      { project: "/p/Demo.fwdata", message: "fingerprint mismatch" },
    ]);
    expect(v.text).toBe("$(book) Vern: Demo $(warning)");
    expect(v.tooltip).toContain("Demo: PanGloss refused the roots: fingerprint mismatch");
    expect(statusView([], undefined, []).text).not.toContain("warning");
  });

  it("keeps PanGloss's reason for a refused word list in the tooltip", () => {
    const v = statusView(
      [],
      undefined,
      [],
      [{ path: "/w/.pangloss/word-lists.ta.toml", reason: "given twice" }],
    );
    expect(v.text).toContain("$(warning)");
    expect(v.tooltip).toContain("PanGloss did not take .pangloss/word-lists.ta.toml: given twice");
  });
});

describe("the refused files in the status tooltip (#597)", () => {
  const list = { path: "/w (x)/.pangloss/word-lists.ta.toml", reason: "[go](command:evil) <b>" };
  const roots = { project: "/p/Demo.fwdata", message: "no", file: "/w/.pangloss/roots.ta.json" };
  const links = (markdown = "") =>
    [...markdown.matchAll(/(?<!\\)\]\((command:[^)]*)\)/g)].map((m) => {
      const [command, query = ""] = (m[1] as string).split("?");
      return [command, JSON.parse(decodeURIComponent(query))[0]];
    });

  it("links each file, and nothing PanGloss's reason says", () => {
    const v = statusView([], undefined, [roots], [list]);
    expect(links(v.markdown)).toEqual([
      ["command:vern.openRefusedFile", roots.file],
      ["command:vern.openRefusedFile", list.path],
    ]);
    expect(v.markdown).toContain("\\[go\\]\\(command:evil\\) \\<b\\>");
  });

  it("leaves no bare address in PanGloss's reason to click", () => {
    const v = statusView(
      [],
      undefined,
      [],
      [{ path: "/w/l.toml", reason: "see https://example.org or www.example.org" }],
    );
    expect(v.markdown).not.toMatch(/https:\/\/|www\./);
  });

  it("has no link for roots whose file is not known, and no markdown with nothing refused", () => {
    const v = statusView([], undefined, [{ project: roots.project, message: "no" }]);
    expect(links(v.markdown)).toEqual([]);
    expect(statusView([], undefined).markdown).toBeUndefined();
  });

  it("lists a list file once, with every grammar's reason (#606)", async () => {
    const offered: string[] = [];
    await chooseRefused(
      undefined,
      [],
      [
        { ...list, grammar: "tam", reason: "no" },
        { ...list, grammar: "swh", reason: "nor this" },
        { path: "/w/other.toml", reason: "x" },
      ],
      async (files) => {
        offered.push(...files.map((f) => `${f.file} ${f.detail}`));
        return undefined;
      },
    );
    expect(offered).toEqual([`${list.path} tam: no; swh: nor this`, "/w/other.toml x"]);
  });

  it("names the grammar of a refused list in the tooltip when it has one (#602)", () => {
    const v = statusView([], undefined, [], [{ ...list, grammar: "tam" }]);
    expect(v.tooltip).toContain(".pangloss/word-lists.ta.toml for tam: ");
  });

  it("opens the one refused file without asking, and asks which when there are several (#602)", async () => {
    const asked: string[][] = [];
    const pick = async (files: readonly { file: string }[]) => {
      asked.push(files.map((f) => f.file));
      return files[1]?.file;
    };
    expect(await chooseRefused(undefined, [], [list], pick)).toBe(list.path);
    expect(await chooseRefused(undefined, [], [], pick)).toBeUndefined();
    expect(asked).toEqual([]);
    expect(await chooseRefused(undefined, [roots], [list], pick)).toBe(list.path);
    expect(asked).toEqual([[roots.file, list.path]]);
    // A link's argument is still only taken when it is one of the refused files.
    expect(await chooseRefused(roots.file, [roots], [list], pick)).toBe(roots.file);
    expect(await chooseRefused("/etc/passwd", [roots], [list], pick)).toBeUndefined();
    expect(asked).toHaveLength(1);
  });

  it("opens only a file refused now", () => {
    expect(refusedFile(list.path, [roots], [list])).toBe(list.path);
    expect(refusedFile(roots.file, [roots], [list])).toBe(roots.file);
    expect(refusedFile("/etc/passwd", [roots], [list])).toBeUndefined();
    expect(refusedFile(undefined, [{ project: "p", message: "no" }], [])).toBeUndefined();
  });

  it("looks up structured line/column for refused roots and word lists (#587)", () => {
    const locatedRoot = { ...roots, line: 4, column: 2 };
    const locatedList = { ...list, line: 7, column: 9 };
    expect(refusedLocationOf(roots.file, [locatedRoot], [locatedList])).toEqual({
      line: 4,
      column: 2,
    });
    expect(refusedLocationOf(list.path, [locatedRoot], [locatedList])).toEqual({
      line: 7,
      column: 9,
    });
    expect(refusedLocationOf("/etc/passwd", [locatedRoot], [locatedList])).toBeUndefined();
  });
});

describe("statusView", () => {
  it("shows the picked project while nothing is loaded", () => {
    expect(statusView([], undefined).text).toContain("no project");
    expect(statusView([], "/p/Demo/Demo.fwdata").text).toBe("$(book) Vern: Demo");
  });

  it("shows a single loaded project's state", () => {
    expect(
      statusView(
        [{ project: "C:\\P\\Demo.fwdata", state: { kind: "loading", project: "x" } }],
        undefined,
      ).text,
    ).toBe("$(sync~spin) Vern: Demo loading");
    expect(
      statusView(
        [
          {
            project: "/p/Demo.fwdata",
            state: { kind: "ready", project: "/p/Demo.fwdata", loadMs: 89 },
          },
        ],
        undefined,
      ).text,
    ).toBe("$(check) Vern: Demo ready (89 ms)");
    const err = statusView(
      [
        {
          project: "/p/Demo.fwdata",
          state: { kind: "error", error: { code: "exited", message: "gone" } },
        },
      ],
      undefined,
    );
    expect(err.text).toBe("$(error) Vern: Demo error");
    expect(err.tooltip).toContain("Demo: exited: gone");
  });

  it("shows every loaded project, each with its own state", () => {
    const v = statusView(
      [
        { project: "/p/A.fwdata", state: { kind: "ready", project: "/p/A.fwdata", loadMs: 90 } },
        { project: "/p/B.fwdata", state: { kind: "loading", project: "/p/B.fwdata" } },
      ],
      "/p/B.fwdata",
    );
    expect(v.text).toBe("$(check) Vern: A ready (90 ms), $(sync~spin) B loading");
    expect(v.tooltip).toContain("A: loaded in 90 ms");
    expect(v.tooltip).toContain("B: loading");
  });
});

describe("languageStatus", () => {
  const sp = (language: string, chars: number) => ({
    start: 0,
    end: chars,
    chars,
    language,
    source: "markup" as const,
  });
  it("lists every language with its share, largest first", () => {
    const v = languageStatus(languageBreakdown([sp("swh", 92), sp("en", 8)]), {
      basis: "accepted",
    });
    expect(v?.text).toBe("$(globe) swh 92% · en 8%");
    expect(v?.tooltip).toContain("swh 92% (92 characters, 1 word)");
    expect(v?.tooltip).toContain("en 8% (8 characters, 1 word)");
  });
  it("shows one language alone and caps a long list", () => {
    expect(languageStatus(languageBreakdown([sp("swh", 5)]))?.text).toBe(
      "$(globe) swh \u00b7 not checked yet",
    );
    const many = languageBreakdown([sp("a", 40), sp("b", 30), sp("c", 20), sp("d", 10)]);
    expect(languageStatus(many)?.text).toBe("$(globe) a · b · c · +1 · not checked yet");
    expect(languageStatus(many)?.tooltip).toContain("d 10%");
  });
  it("is hidden when there is no text", () => {
    expect(languageStatus(languageBreakdown([]))).toBeUndefined();
  });
});

describe("languageStatus basis (O30)", () => {
  const sp = (language: string, chars: number) => ({
    start: 0,
    end: chars,
    chars,
    language,
    source: "markup" as const,
  });
  const b = languageBreakdown([sp("swh", 92), sp("en", 8)]);

  it("says the share is of accepted words once the check has answered", () => {
    const v = languageStatus(b, { basis: "accepted" });
    expect(v?.text).toBe("$(globe) swh 92% \u00b7 en 8%");
    expect(v?.tooltip).toContain("Of the words that were known");
  });

  it("marks the declared primary language as assumed when no word was accepted", () => {
    const v = languageStatus(languageBreakdown([sp("swh", 5)]), {
      basis: "assumed",
      assumed: "swh",
    });
    expect(v?.text).toBe("$(globe) (assumed) swh");
    expect(v?.tooltip).toContain("No word was known");
  });

  it("a draft whose words are half unknown never reads 100% (#230)", () => {
    const one = languageBreakdown([sp("ta", 50)]);
    const v = languageStatus(one, { basis: "accepted", words: { known: 50, unknown: 50 } });
    expect(v?.text).toBe("$(globe) ta \u00b7 50% of words known");
    expect(v?.text).not.toContain("100%");
    expect(v?.tooltip).toContain("100 words checked: 50 known, 50 not known (50% known).");
    expect(v?.tooltip).toContain("leaving out words in another script and words marked fine");
  });

  it("rounds the known share down, so 100% means every word", () => {
    const one = languageBreakdown([sp("ta", 50)]);
    expect(
      languageStatus(one, { basis: "accepted", words: { known: 999, unknown: 1 } })?.text,
    ).toBe("$(globe) ta \u00b7 99% of words known");
  });

  it("keeps the plain share when every checked word was known", () => {
    expect(
      languageStatus(languageBreakdown([sp("ta", 50)]), {
        basis: "accepted",
        words: { known: 8, unknown: 0 },
      })?.text,
    ).toBe("$(globe) ta 100%");
  });

  it("keeps each language's share beside the known share when there are several", () => {
    expect(languageStatus(b, { basis: "accepted", words: { known: 6, unknown: 4 } })?.text).toBe(
      "$(globe) swh 92% \u00b7 en 8% \u00b7 60% of words known",
    );
  });

  it("says a nothing-known document is assumed and how few words were known", () => {
    const v = languageStatus(languageBreakdown([sp("ta", 5)]), {
      basis: "assumed",
      assumed: "ta",
      words: { known: 0, unknown: 9 },
    });
    expect(v?.text).toBe("$(globe) (assumed) ta \u00b7 0% of words known");
  });

  it("says before any check that the text was not checked yet", () => {
    const v = languageStatus(languageBreakdown([sp("ta", 5)]), { basis: "declared" });
    expect(v?.text).toBe("$(globe) ta \u00b7 not checked yet");
    expect(v?.tooltip).toContain("Not checked yet");
  });

  it("says spell check is off, not 'not checked yet', when it is off", () => {
    const v = languageStatus(languageBreakdown([sp("ta", 5)]), {
      basis: "declared",
      spellOff: true,
    });
    expect(v?.text).toBe("$(globe) ta \u00b7 spell check is off");
    expect(v?.tooltip).toContain("Spell check is off");
    expect(v?.tooltip).not.toContain("Not checked yet");
  });

  it("keeps the declared wording before any check", () => {
    expect(languageStatus(b, { basis: "declared" })?.tooltip).not.toContain("known");
    expect(languageStatus(b)?.tooltip).toContain("Not checked yet");
  });
});

describe("grammarChangeStatus (#327, #336)", () => {
  const at = (project: string, change: GrammarChange, time = "10:00") => ({
    project,
    change,
    time,
  });
  const changed: GrammarChange = { kind: "changed", since: 1 };

  it("is hidden while every project is as Vern read it", () => {
    expect(grammarChangeStatus([at("/p/tam/tam.fwdata", { kind: "current" })])).toBeUndefined();
    expect(grammarChangeStatus([])).toBeUndefined();
  });

  it("says in plain words that the project changed in FieldWorks, and what a reload does", () => {
    const v = grammarChangeStatus([at("/p/tam/tam.fwdata", changed, "10:05")]);
    expect(v?.text).toBe("$(warning) tam: changed in FieldWorks, click to reload");
    expect(v?.tooltip).toContain("seen at 10:05");
    expect(v?.tooltip).toContain("builds the grammar again");
    expect(v?.tooltip).toContain("never reloads by itself");
    expect(`${v?.text}${v?.tooltip}`).not.toMatch(/fwdata|LCM/i);
  });

  it("says FieldWorks is still saving when a reload was refused", () => {
    const v = grammarChangeStatus([
      at("/p/tam/tam.fwdata", { kind: "writing", since: 1 }, "10:06"),
    ]);
    expect(v?.text).toBe("$(sync) tam: FieldWorks is still saving, click to try again");
    expect(v?.tooltip).toContain("nothing was loaded");
  });

  it("names every project that changed, an extra one among them (#336)", () => {
    const v = grammarChangeStatus([
      at("/p/tam/tam.fwdata", { kind: "current" }),
      at("/p/swh/swh.fwdata", changed, "10:07"),
      at("/p/ind/ind.fwdata", changed, "10:08"),
    ]);
    expect(v?.text).toBe("$(warning) swh, ind: changed in FieldWorks, click to reload");
    expect(v?.tooltip).toContain("swh changed in FieldWorks (seen at 10:07)");
    expect(v?.tooltip).toContain("ind changed in FieldWorks (seen at 10:08)");
    expect(v?.tooltip).not.toContain("tam");
  });

  it("says which project is still being saved when only some are", () => {
    const v = grammarChangeStatus([
      at("/p/tam/tam.fwdata", changed),
      at("/p/swh/swh.fwdata", { kind: "writing", since: 1 }),
    ]);
    expect(v?.text).toBe(
      "$(warning) tam: changed in FieldWorks; swh: FieldWorks is still saving, click to reload",
    );
  });
});

describe("two projects with one file name (#636)", () => {
  const names = new Map([
    ["/cache/1/P.fwdata", "P (north)"],
    ["/cache/2/P.fwdata", "P (south)"],
  ]);
  const nameOf = (path: string) => names.get(path) ?? path;
  const loaded = [...names.keys()].map((project) => ({
    project,
    state: { kind: "idle" } as const,
  }));
  const refusal = { project: "/cache/2/P.fwdata", message: "no", file: "/w/roots.ta.json" };

  it("names each in the status bar, its engine lines and the roots refusal line", () => {
    const v = statusView(loaded, undefined, [refusal], [], nameOf);
    expect(v.text).toBe("$(book) Vern: P (north) idle, $(book) P (south) idle $(warning)");
    expect(v.tooltip.split("\n").slice(0, 3)).toEqual([
      "P (south): PanGloss refused the roots: no",
      "P (north): stopped",
      "P (south): stopped",
    ]);
  });

  it("names the picked project so while nothing is loaded", () => {
    expect(statusView([], "/cache/1/P.fwdata", [], [], nameOf).text).toBe(
      "$(book) Vern: P (north)",
    );
  });

  it("names the refused roots file's project so in the list to open", async () => {
    let shown: string[] = [];
    await chooseRefused(
      undefined,
      [refusal, { project: "/cache/1/P.fwdata", message: "no", file: "/w2/roots.ta.json" }],
      [],
      async (files) => {
        shown = files.map((f) => f.detail);
        return undefined;
      },
      nameOf,
    );
    expect(shown).toEqual(["P (south): no", "P (north): no"]);
  });

  it("names a changed project so", () => {
    const v = grammarChangeStatus(
      [{ project: "/cache/2/P.fwdata", change: { kind: "changed", since: 0 }, time: "1:00" }],
      nameOf,
    );
    expect(v?.text).toBe("$(warning) P (south): changed in FieldWorks, click to reload");
  });
});

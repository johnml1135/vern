import { describe, expect, it } from "vitest";
import { ADDED_STEMS_NOTE, exportNote, exportSearch, type WorkspaceHit } from "../src/index.ts";

const hit = (over: Partial<WorkspaceHit> & { wordform: string }): WorkspaceHit => ({
  answer: "confirmed",
  analyses: [],
  occurrences: [],
  occurrenceCount: 0,
  perFile: {},
  ...over,
});

const morph = (headword: string, gloss: string) => ({
  form: headword,
  formWs: "ta",
  headword,
  gloss,
  glossWs: "en",
  kind: "stem" as const,
  guessed: false,
  entryId: "e",
  formId: "f",
  msaId: "m",
});

const whole = {
  coverage: { words: { searched: 9, total: 9 }, files: { searched: 2, total: 2 } },
  confirm: { survivors: 3, parsed: 3, stopped: false },
};

describe("exportSearch (#227)", () => {
  const hits: WorkspaceHit[] = [
    hit({
      wordform: "செல்கிறான்",
      occurrenceCount: 5,
      perFile: { "b.txt": 2, "a.txt": 3 },
      analyses: [
        {
          id: "1",
          index: 0,
          surface: "x",
          guessed: false,
          morphs: [morph("செல்", "go"), morph("-கிறான்", "")],
        },
      ],
    }),
    hit({
      wordform: "செல்ல",
      answer: "maybe",
      reason: "confirm.stopped",
      occurrenceCount: 1,
      perFile: { "a.txt": 1 },
    }),
    hit({ wordform: "no", answer: "no" }),
  ];

  it("lists every hit that is not a No, with tokens, files, analyses and tokens per file, by tab", () => {
    const rows = exportSearch({ hits, ...whole }, "tsv")
      .trimEnd()
      .split("\n")
      .map((l) => l.split("\t"));
    expect(rows).toEqual([
      ["# Searched 9 of 9 words in 2 of 2 files."],
      ["form", "answer", "tokens", "files", "analysis", "file counts", "reason"],
      ["செல்கிறான்", "confirmed", "5", "2", "செல் (go) + -கிறான்", "a.txt: 3; b.txt: 2", ""],
      ["செல்ல", "maybe", "1", "1", "", "a.txt: 1", "confirm.stopped"],
    ]);
  });

  it("quotes commas, quotes and newlines in a CSV and starts with a byte-order mark", () => {
    const csv = exportSearch(
      {
        hits: [hit({ wordform: 'a,"b"', occurrenceCount: 2, perFile: { "x, y.txt": 2 } })],
        ...whole,
      },
      "csv",
    );
    expect(
      csv.startsWith(
        "\uFEFF# Searched 9 of 9 words in 2 of 2 files.\r\nform,answer,tokens,files,analysis,file counts,reason\r\n",
      ),
    ).toBe(true);
    expect(csv).toContain('"a,""b""",confirmed,2,1,,"x, y.txt: 2",\r\n');
  });

  it("keeps a tab or a newline in a form from breaking a TSV row", () => {
    const tsv = exportSearch(
      { hits: [hit({ wordform: "a\tb\nc", perFile: {} })], ...whole },
      "tsv",
    );
    expect(tsv.trimEnd().split("\n")).toHaveLength(3);
    expect(tsv.split("\n")[2]?.split("\t")[0]).toBe("a b c");
  });

  it("says in a first line when the search was partial or stopped, so a saved file never reads as complete", () => {
    const note = exportNote({
      coverage: { words: { searched: 20000, total: 30188 }, files: { searched: 450, total: 450 } },
      confirm: { survivors: 700, parsed: 312, stopped: true },
    });
    expect(note).toBe(
      "# Partial: searched 20,000 of 30,188 words in 450 of 450 files; stopped after parsing 312 of 700 words, the rest are maybe.",
    );
  });

  it("keeps a form that starts with = + - or @ from being read as a spreadsheet formula (#284)", () => {
    const forms = ["=1+1", "+x", "-y", "@z", "ok-"];
    const hs = forms.map((wordform) => hit({ wordform }));
    const tsv = exportSearch({ hits: hs, ...whole }, "tsv")
      .trimEnd()
      .split("\n")
      .slice(2);
    expect(tsv.map((r) => r.split("\t")[0])).toEqual(["'=1+1", "'+x", "'-y", "'@z", "ok-"]);
    const csv = exportSearch({ hits: hs, ...whole }, "csv")
      .trimEnd()
      .split("\r\n")
      .slice(2);
    expect(csv.map((r) => r.split(",")[0])).toEqual(["'=1+1", "'+x", "'-y", "'@z", "ok-"]);
  });

  it("says in the note how many hits lack their morph line, so an export after Cancel never reads as complete", () => {
    const hs = [
      hit({ wordform: "a", untraced: { form: "a" } }),
      hit({ wordform: "b" }),
      hit({ wordform: "c", untraced: { form: "c" } }),
    ];
    const tsv = exportSearch({ hits: hs, ...whole }, "tsv");
    expect(tsv.split("\n")[0]).toContain("morph lines missing for 2 of 3 hits");
    expect(exportSearch({ hits: [hit({ wordform: "b" })], ...whole }, "tsv")).not.toContain(
      "morph lines missing",
    );
  });

  it("guards a form that starts with a tab or a return in a CSV, and leaves a Tamil form alone (#284)", () => {
    const forms = ["\t=1", "\r=1", "=1", "+1", "-1", "@1", "செல்கிறான்"];
    const csv = exportSearch({ hits: forms.map((wordform) => hit({ wordform })), ...whole }, "csv");
    expect(csv).toContain("\r\n'\t=1,");
    expect(csv).toContain('"\'\r=1"');
    expect(csv).toContain("\r\nசெல்கிறான்,");
    expect(csv).not.toContain("\r\n\t");
  });
});

describe("an export of a search that did not look at Added stems (vern#707)", () => {
  it("says so on its first line", () => {
    const outcome = {
      coverage: { words: { searched: 1, total: 1 }, files: { searched: 1, total: 1 } },
      confirm: { survivors: 0, parsed: 0, stopped: false },
    };
    expect(exportNote({ ...outcome, addedStemsUnsearched: true })).toContain(ADDED_STEMS_NOTE);
    expect(exportNote(outcome)).not.toContain(ADDED_STEMS_NOTE);
  });
});

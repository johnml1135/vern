import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FakeEngine } from "@vern/engine";
import { afterEach, describe, expect, it } from "vitest";
import { WordListStore, wordListsFilePath } from "./spell-ignore.ts";
import { importFieldWorksWords, type RunPanGloss } from "./spell-import.ts";

const makeStore = () => {
  const engine = new FakeEngine({ known: [], analyses: {} });
  const loaded = engine.loadProject("/p");
  return new WordListStore(async (req) => {
    await loaded;
    return engine.patchWordLists(req);
  });
};

const formatAccepted = (language: string, words: readonly string[]): string => {
  const sorted = [...new Set(words.map((w) => w.normalize("NFD")))].sort();
  const list =
    sorted.length === 0
      ? "accepted = []\n"
      : `accepted = [\n${sorted.map((w) => `  ${JSON.stringify(w)},\n`).join("")}]\n`;
  return `format = "pangloss-word-lists/v2"\nlanguage = ${JSON.stringify(language)}\n${list}ignored = []\n`;
};

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "vern-import-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** What a run of the fake pangloss was asked, and what temporary folder it wrote into. */
interface Call {
  args: string[];
  out: string;
  outExistedBefore: boolean;
}

/**
 * Stands in for `pangloss import-fieldworks-words` (v0.45.0): finds `<dir>/<tag with - as _>.dic`, writes the canonical
 * document to a new `--out` (an existing one is refused), and prints the `--json` result or a `pangloss.error`.
 */
function fakePangloss(calls: Call[] = [], skipped: unknown[] = []): RunPanGloss {
  return async (_binary, args) => {
    const at = (flag: string) => args[args.indexOf(flag) + 1] as string;
    const language = at("--language");
    const out = at("--out");
    const dir = at("--dir");
    calls.push({ args: [...args], out, outExistedBefore: existsSync(out) });
    const error = (code: string, message: string) => ({
      code: 1,
      stdout: JSON.stringify({
        type: "error",
        schema: "pangloss.error",
        schemaVersion: 1,
        code,
        message,
      }),
      stderr: message,
    });
    if (existsSync(out)) return error("output_unwritable", `${out}: File exists`);
    const file = join(dir, `${language.replace(/-/g, "_")}.dic`);
    if (!existsSync(file))
      return error("dictionary_not_found", `${dir}: no .dic for language "${language}"`);
    const text = readFileSync(file, "utf8");
    if (text.trim() === "") return error("dictionary_malformed", `${file}: the file is empty`);
    const words = text
      .split(/\r?\n/)
      .slice(1)
      .map((l) => l.split("/")[0]?.trim() ?? "")
      .filter((w) => w !== "" && w !== "XXPatternWordDoNotDeleteXX");
    writeFileSync(out, formatAccepted(language, words));
    return {
      code: 0,
      stdout: JSON.stringify({
        schema: "pangloss.import-fieldworks-words",
        schemaVersion: 1,
        language,
        source: file,
        out,
        accepted: words.length,
        skipped,
      }),
      stderr: "",
    };
  };
}

const head = (lang: string) => `format = "pangloss-word-lists/v2"\nlanguage = "${lang}"\n`;

describe("importing FieldWorks added words with pangloss import-fieldworks-words", () => {
  it("merges each project language's words into .pangloss/word-lists.<lang>.toml, leaving languages with no .dic out", async () => {
    const fw = tmp();
    const root = tmp();
    writeFileSync(join(fw, "ngq.dic"), "3\nXXPatternWordDoNotDeleteXX/C\nchenchihi\nembunduki\n");
    writeFileSync(join(fw, "fil_Latn_PH.dic"), "2\nXXPatternWordDoNotDeleteXX/C\nbahay\n");
    writeFileSync(join(fw, "foo.dic"), "2\nXXPatternWordDoNotDeleteXX/C\ndebris\n");
    const calls: Call[] = [];
    const r = await importFieldWorksWords({
      binary: "pangloss",
      dir: fw,
      root,
      languages: ["ngq", "fil-Latn-PH", "swh"],
      store: makeStore(),
      run: fakePangloss(calls),
    });
    expect(r.failed).toEqual([]);
    expect(r.done).toEqual([
      {
        lang: "ngq",
        file: "ngq.dic",
        total: 2,
        added: 2,
        addedWords: ["chenchihi", "embunduki"],
        keptIgnored: 0,
        skipped: [],
      },
      {
        lang: "fil-Latn-PH",
        file: "fil_Latn_PH.dic",
        total: 1,
        added: 1,
        addedWords: ["bahay"],
        keptIgnored: 0,
        skipped: [],
      },
    ]);
    expect(readFileSync(wordListsFilePath(root, "ngq"), "utf8")).toBe(
      `${head("ngq")}accepted = [\n  "chenchihi",\n  "embunduki",\n]\nignored = []\n`,
    );
    expect(readFileSync(wordListsFilePath(root, "fil-Latn-PH"), "utf8")).toContain('"bahay"');
    expect(existsSync(wordListsFilePath(root, "swh"))).toBe(false);
    expect(calls[0]?.args).toEqual([
      "import-fieldworks-words",
      "--language",
      "ngq",
      "--dir",
      fw,
      "--out",
      calls[0]?.out,
      "--json",
    ]);
  });

  it("writes into a new temporary folder each time (PanGloss refuses an existing --out) and removes it", async () => {
    const fw = tmp();
    const root = tmp();
    writeFileSync(join(fw, "ngq.dic"), "2\nXXPatternWordDoNotDeleteXX/C\na\n");
    const calls: Call[] = [];
    const run = fakePangloss(calls);
    const store = makeStore();
    await importFieldWorksWords({ binary: "p", dir: fw, root, languages: ["ngq"], store, run });
    await importFieldWorksWords({ binary: "p", dir: fw, root, languages: ["ngq"], store, run });
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c.outExistedBefore).toBe(false);
      expect(existsSync(dirname(c.out))).toBe(false);
    }
    expect(calls[0]?.out).not.toBe(calls[1]?.out);
  });

  it("adds only the new words on a second import", async () => {
    const fw = tmp();
    const root = tmp();
    writeFileSync(join(fw, "ngq.dic"), "2\nXXPatternWordDoNotDeleteXX/C\na\n");
    const store = makeStore();
    const run = fakePangloss();
    await importFieldWorksWords({ binary: "p", dir: fw, root, languages: ["ngq"], store, run });
    writeFileSync(join(fw, "ngq.dic"), "3\nXXPatternWordDoNotDeleteXX/C\na\nb\n");
    const again = await importFieldWorksWords({
      binary: "p",
      dir: fw,
      root,
      languages: ["ngq"],
      store,
      run,
    });
    expect(again.done[0]).toMatchObject({ total: 2, added: 1 });
    expect(readFileSync(wordListsFilePath(root, "ngq"), "utf8")).toBe(
      `${head("ngq")}accepted = [\n  "a",\n  "b",\n]\nignored = []\n`,
    );
  });

  it("keeps the ignored list, and a word the person ignored stays ignored instead of becoming accepted", async () => {
    const fw = tmp();
    const root = tmp();
    mkdirSync(dirname(wordListsFilePath(root, "ngq")), { recursive: true });
    writeFileSync(
      wordListsFilePath(root, "ngq"),
      `${head("ngq")}accepted = ["mine"]\nignored = ["chenchihi", "Yerusalemu"]\n`,
    );
    writeFileSync(join(fw, "ngq.dic"), "3\nXXPatternWordDoNotDeleteXX/C\nchenchihi\nembunduki\n");
    const r = await importFieldWorksWords({
      binary: "p",
      dir: fw,
      root,
      languages: ["ngq"],
      store: makeStore(),
      run: fakePangloss(),
    });
    expect(r.done[0]).toMatchObject({
      total: 2,
      added: 1,
      addedWords: ["embunduki"],
      keptIgnored: 1,
    });
    expect(readFileSync(wordListsFilePath(root, "ngq"), "utf8")).toBe(
      `${head("ngq")}accepted = [\n  "embunduki",\n  "mine",\n]\nignored = [\n  "Yerusalemu",\n  "chenchihi",\n]\n`,
    );
  });

  it("reports the entries PanGloss left out, with their lines", async () => {
    const fw = tmp();
    const root = tmp();
    writeFileSync(join(fw, "ngq.dic"), "2\nXXPatternWordDoNotDeleteXX/C\na\n");
    const skipped = [{ line: 4, entry: "a b", reason: "white space" }];
    const r = await importFieldWorksWords({
      binary: "p",
      dir: fw,
      root,
      languages: ["ngq"],
      store: makeStore(),
      run: fakePangloss([], skipped),
    });
    expect(r.done[0]?.skipped).toEqual(skipped);
  });

  it("says what PanGloss said when it refuses a dictionary (malformed, unreadable), and goes on with the others", async () => {
    const fw = tmp();
    const root = tmp();
    writeFileSync(join(fw, "ngq.dic"), "");
    writeFileSync(join(fw, "swh.dic"), "2\nXXPatternWordDoNotDeleteXX/C\nkitabu\n");
    const r = await importFieldWorksWords({
      binary: "p",
      dir: fw,
      root,
      languages: ["ngq", "swh"],
      store: makeStore(),
      run: fakePangloss(),
    });
    expect(r.failed).toEqual([
      {
        lang: "ngq",
        code: "dictionary_malformed",
        message: expect.stringContaining("the file is empty"),
      },
    ]);
    expect(r.done.map((d) => d.lang)).toEqual(["swh"]);
    expect(existsSync(wordListsFilePath(root, "ngq"))).toBe(false);
  });

  it("says why when PanGloss cannot be run at all", async () => {
    const r = await importFieldWorksWords({
      binary: "/nope/pangloss",
      dir: tmp(),
      root: tmp(),
      languages: ["ngq"],
      store: makeStore(),
      run: async () => ({ code: -1, stdout: "", stderr: "spawn /nope/pangloss ENOENT" }),
    });
    expect(r.failed).toEqual([
      { lang: "ngq", code: "run_failed", message: "spawn /nope/pangloss ENOENT" },
    ]);
  });

  it("reports a list file it cannot merge into, and leaves it as it was", async () => {
    const fw = tmp();
    const root = tmp();
    mkdirSync(dirname(wordListsFilePath(root, "ngq")), { recursive: true });
    const bad = `${head("ngq")}accepted = [\n`;
    writeFileSync(wordListsFilePath(root, "ngq"), bad);
    writeFileSync(join(fw, "ngq.dic"), "2\nXXPatternWordDoNotDeleteXX/C\na\n");
    const r = await importFieldWorksWords({
      binary: "p",
      dir: fw,
      root,
      languages: ["ngq"],
      store: makeStore(),
      run: fakePangloss(),
    });
    expect(r.failed[0]).toMatchObject({ lang: "ngq", code: "word_lists" });
    expect(readFileSync(wordListsFilePath(root, "ngq"), "utf8")).toBe(bad);
  });

  it("leaves --dir out when the host names none, so PanGloss reads %APPDATA%\\hunspell itself", async () => {
    const calls: Call[] = [];
    await importFieldWorksWords({
      binary: "p",
      dir: undefined,
      root: tmp(),
      languages: ["ngq"],
      store: makeStore(),
      run: async (_b, args) => {
        calls.push({ args: [...args], out: "", outExistedBefore: false });
        return { code: 1, stdout: "", stderr: "nothing" };
      },
    });
    expect(calls[0]?.args).not.toContain("--dir");
  });
});

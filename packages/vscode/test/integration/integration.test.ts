import * as assert from "node:assert";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  extractFiles,
  ServeEngine,
  type SourceFile,
  vernacularFilter,
  wordsOfExtraction,
} from "@vern/engine";
import { readSourceText } from "@vern/extract";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import type { GuideRunReport } from "../../src/features/guide.ts";
import { ensureTamSample } from "../fixtures/tam-sample.ts";
import { takeScreenshot } from "../suite/screenshot.ts";
import { tracedHit } from "../suite/search-traced.ts";
import { setSetting } from "../suite/settings.ts";

// The integration suite (#218, "definition of done" item 1): the real pinned PanGloss and the public tam sample
// grammar on a generated real-sized workspace (thousands of files, tens of thousands of words, a 56,000-line word
// list). scripts/integration.mjs makes the workspace and the manifest of what is planted where; each test asserts an
// outcome the owner's real bugs would have broken (a whole document skipped, a root search that found nothing) and a
// time budget, and takes the pictures of docs/walkthroughs (test-results/screens, the CI artifact).
const manifestPath = process.env.VERN_INTEGRATION_MANIFEST;
const bin = process.env.PANGLOSS_BIN;

interface Planted {
  word: string;
  file: string;
  line: number;
  column: number;
}
/** A generated Word or OpenDocument draft (#231): `rootWord` stands on paragraph `rootLine` (0-based). */
interface OfficeDraft {
  file: string;
  paragraphs: string[];
  rootWord: string;
}
interface Manifest {
  workspace: string;
  project: string;
  guide: string;
  corpusFiles: number;
  corpusTokens: number;
  guideLines: number;
  wordList: { file: string; lines: number; distinct: number; misspelling: string };
  story: { file: string; lines: string[]; misspellingLine: number; misspellingColumn: number };
  storyMd: { file: string };
  storyUsfm: { file: string };
  wordListMd: { file: string };
  office: {
    docx: OfficeDraft & { rootLine: number };
    odt: OfficeDraft & { rootLine: number; rootColumn: number };
    long: { file: string; paragraphs: number };
  };
  drafts: {
    dir: string;
    mixed: { docx: string; odt: string; paragraphs: string[] };
    edited: { docx: string; paragraphs: string[] };
    suggest: { docx: string; word: string };
    markedEn: { docx: string; paragraphs: string[]; ignoredRuns: number };
    longMarked: { docx: string; paragraphs: number; misspelling: string };
  };
  notTextFiles: string[];
  planted: Planted[];
  unknown: { word: string; tokens: number; files: { file: string; count: number }[] }[];
  entries: { root: string; suffix: string };
}
const manifest: Manifest | undefined = manifestPath
  ? JSON.parse(readFileSync(manifestPath, "utf8"))
  : undefined;

// The words the manifest was made for (scripts/integration-fixture.mjs checks them against `pangloss parse`).
const ROOT_FORMS = ["சென்றான்", "செல்வான்", "செல்கிறான்", "சென்றாள்", "செல்வாள்"];
const SUFFIX_FORMS = ["சென்றான்", "செல்வான்", "செல்கிறான்", "வருவான்", "பார்த்தான்", "நடந்தான்", "ஆடினான்"];

/** Seconds a step may take on a CI runner (2 cores); several times what it takes on a developer machine. */
// About five times what a CI runner takes (spell 9.5 s, Search 16 s and 12.6 s, Root finder about 20 s since v0.39.32 proposes for 7,468 words (53 s on a loaded runner; it was 4 s when it proposed nothing), hover 0.1 s warm and
// 4 s on a cold engine locally): a tenfold slowdown, the kind of bug #218 is about, fails; a loaded runner does not.
/** The longest the extension host may be held while a 56,000-line Markdown file is read (#253). */
const HOST_BLOCK_LIMIT_MS = 900;

const BUDGET_S = {
  open: 20,
  hover: 15,
  search: 90,
  rootFinder: 120,
  spell: 60,
  guide: 30,
  words: 150,
  // A 4,000-paragraph .docx unpacked and read: about 0.1 s locally (#231); 10 s is a hundredfold, for a loaded runner.
  office: 10,
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what: string, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond() && Date.now() < deadline) await sleep(100);
  assert.ok(cond(), `timed out after ${ms / 1000} s waiting for ${what}`);
}

const slashes = (p: string) => p.replace(/\\/g, "/");
const timings: Record<string, number> = {};
const resultsDir = resolve(__dirname, "../../../../test-results");

/** Runs one step, records how long it took and fails when it took longer than its budget. */
async function timed<T>(
  step: keyof typeof BUDGET_S,
  what: string,
  run: () => PromiseLike<T>,
): Promise<T> {
  const t0 = Date.now();
  const out = await run();
  const s = (Date.now() - t0) / 1000;
  timings[`${step}: ${what}`] = s;
  mkdirSync(resultsDir, { recursive: true });
  appendFileSync(
    join(resultsDir, "integration-timings.txt"),
    `${s.toFixed(1)} s\t${step}: ${what}\n`,
  );
  console.log(`[integration] ${step}: ${what} took ${s.toFixed(1)} s (budget ${BUDGET_S[step]} s)`);
  assert.ok(
    s <= BUDGET_S[step],
    `${step}: ${what} took ${s.toFixed(1)} s, budget ${BUDGET_S[step]} s`,
  );
  return out;
}

const hoverText = (hovers: vscode.Hover[]) =>
  hovers
    .flatMap((h) => h.contents)
    .map((c) => (typeof c === "string" ? c : c.value))
    .join("\n");

suite("vern integration on the tam sample", () => {
  let api: VernApi;
  const m = manifest as Manifest;
  const file = (rel: string) => vscode.Uri.file(join(m.workspace, rel));

  suiteSetup(async function () {
    if (!manifest || !bin) {
      if (process.env.CI) assert.fail("VERN_INTEGRATION_MANIFEST and PANGLOSS_BIN are not set");
      return this.skip();
    }
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    api = await ext.activate();
    const cfg = vscode.workspace.getConfiguration();
    const g = vscode.ConfigurationTarget.Global;
    await cfg.update("workbench.startupEditor", "none", g);
    await cfg.update("workbench.tips.enabled", false, g);
    await cfg.update("editor.minimap.enabled", false, g);
    await cfg.update("editor.fontSize", 17, g);
    await cfg.update("workbench.secondarySideBar.defaultVisibility", "hidden", g);
    await cfg.update("workbench.layoutControl.enabled", false, g);
    await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
    await setSetting("pangloss.path", bin);
    await timed("open", "pick the tam sample project", async () => {
      await vscode.commands.executeCommand("vern.pickProject", { path: m.project });
      assert.ok(api.getIndex(), "the sample project index is open");
    });
  });

  suiteTeardown(async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    if (Object.keys(timings).length > 0)
      console.log(`[integration] timings ${JSON.stringify(timings)}`);
  });

  test("spell check of a short Tamil passage: grammar words are quiet, the misspelling is marked and has a quick fix list", async () => {
    const doc = await vscode.workspace.openTextDocument(file(m.story.file));
    const editor = await vscode.window.showTextDocument(doc);
    await timed("spell", "the short passage", async () => {
      await until(() => api.spellStatusText() === "$(check) Spell: on", "Spell: on", 120_000);
    });
    const marked = api.spellFindings(doc.uri).map((f) => f.word);
    assert.deepStrictEqual(marked, [m.wordList.misspelling], "only the misspelling is marked");
    // One unknown word among the story's words: the language item says so, not a bare share of the known ones (#230).
    await until(
      () => /of words known/.test(api.languageStatusText()),
      "the language item to say how many words were known",
      60_000,
    );
    assert.match(api.languageStatusText(), /^\$\(globe\) ta \u00b7 \d{1,2}% of words known$/);
    assert.match(api.languageStatusTooltip(), /words checked: \d+ known, 1 not known/);
    const at = new vscode.Position(m.story.misspellingLine, m.story.misspellingColumn + 1);
    editor.selection = new vscode.Selection(at, at);
    await vscode.commands.executeCommand("workbench.actions.view.problems");
    await takeScreenshot("spell-tamil-problems", { theme: "both", settleMs: 3000 });
    await vscode.commands.executeCommand("workbench.action.closePanel");
    await vscode.commands.executeCommand("editor.action.showHover");
    const hover = hoverText(
      await vscode.commands.executeCommand<vscode.Hover[]>(
        "vscode.executeHoverProvider",
        doc.uri,
        at,
      ),
    );
    assert.match(hover, /not recognized/, "the hover says it in a Writer's words");
    assert.doesNotMatch(hover, /unparsed|stopped \(cap\)/, "no linguist code in the hover text");
    await takeScreenshot("spell-tamil-hover", { theme: "both", settleMs: 3000 });
    // The Quick Fix list of an unknown word: plain entries first, the linguist ones below, marked (#279).
    const wordRange = doc.getWordRangeAtPosition(at) ?? new vscode.Range(at, at);
    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
      "vscode.executeCodeActionProvider",
      doc.uri,
      wordRange,
      vscode.CodeActionKind.QuickFix.value,
    );
    const titles = actions.map((a) => a.title).filter((t) => !t.startsWith("Change to"));
    const word = m.wordList.misspelling;
    const tail = titles.slice(-3);
    assert.strictEqual(
      titles.filter((t) => /^(Ignore|Add ".*" to the word list)/.test(t)).length,
      0,
      "one way to say a word is fine",
    );
    assert.ok(
      titles.some((t) => t.startsWith(`This word is fine: stop marking "${word}" (kept in `)),
    );
    assert.strictEqual(tail[0], `Add "${word}" with details (for linguists)...`);
    assert.strictEqual(tail[1], "Edit the words added to the grammar (for linguists)...");
    assert.strictEqual(tail[2], `Show the grammar's reading of "${word}" (for linguists)`);
    for (const t of titles)
      if (/\b(stem|gloss|msa|analysis|class)\b/i.test(t))
        assert.ok(t.includes("(for linguists)"), `a linguist word without its mark: ${t}`);
    await vscode.commands.executeCommand("editor.action.quickFix");
    await takeScreenshot("spell-tamil-quickfix", { theme: "both", settleMs: 3000 });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  test("the add-word menu and the class picker name each class and show up to three of its roots (PanGloss classInfo, #1262)", async () => {
    const doc = await vscode.workspace.openTextDocument(file(m.story.file));
    const editor = await vscode.window.showTextDocument(doc);
    await until(() => api.spellStatusText() === "$(check) Spell: on", "Spell: on", 120_000);
    const at = new vscode.Position(m.story.misspellingLine, m.story.misspellingColumn + 1);
    editor.selection = new vscode.Selection(at, at);
    const wordRange = doc.getWordRangeAtPosition(at) ?? new vscode.Range(at, at);
    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
      "vscode.executeCodeActionProvider",
      doc.uri,
      wordRange,
      vscode.CodeActionKind.QuickFix.value,
    );
    const adds = actions.map((a) => a.title).filter((t) => /^Add ".*" as a new word: /.test(t));
    console.log(`[integration] add-word entries: ${JSON.stringify(adds)}`);
    assert.ok(adds.length > 0, "the sample grammar proposes classes for the unknown word");
    assert.ok(adds.length <= 3, "at most three add-word entries");
    for (const t of adds) {
      assert.doesNotMatch(t, /sig_/, `an id in a menu line: ${t}`);
      assert.match(t, /\(e\.g\. [^()]+\)/, `sample roots in the line: ${t}`);
      const roots = /\(e\.g\. ([^()]+)\)/.exec(t)?.[1]?.split(", ") ?? [];
      assert.ok(roots.length >= 1 && roots.length <= 3, `up to three roots: ${t}`);
    }
    // #398: the lines are told apart by the class itself (its name, features or entry count), not only by their roots.
    const classNames = adds.map((t) => t.replace(/\s*\(e\.g\. [^()]+\)/, ""));
    assert.strictEqual(
      new Set(classNames).size,
      classNames.length,
      `the add-word lines differ before their roots: ${JSON.stringify(classNames)}`,
    );
    await vscode.commands.executeCommand("editor.action.quickFix");
    await takeScreenshot("add-word-menu-roots", { theme: "both", settleMs: 3000 });
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    await vscode.commands.executeCommand("hideCodeActionWidget");
    // The Other... form's first step is the class picker: names, then roots, never an id.
    const other = actions.find((a) => a.command?.command === "vern.spell.addStemOther");
    assert.ok(other?.command, "the Other... entry");
    void vscode.commands.executeCommand(
      "vern.spell.addStemOther",
      ...(other.command.arguments ?? []),
    );
    await sleep(3000);
    await takeScreenshot("class-picker-roots", { theme: "both", settleMs: 2000 });
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  test("the sample is the real size the personas work at, and the generated workspace is on disk", async () => {
    // Facts about the fixture, so a smaller one cannot make the other tests pass by being easy.
    assert.ok(
      (api.getIndex()?.counts().entries ?? 0) > 2500,
      "the tam sample has about 2,900 entries",
    );
    assert.ok(m.corpusFiles >= 3000, `${m.corpusFiles} corpus files`);
    assert.ok(m.corpusTokens >= 40_000, `${m.corpusTokens} corpus tokens`);
    assert.strictEqual(m.wordList.lines, 56_000);
    assert.ok(m.wordList.distinct > 5000, `${m.wordList.distinct} distinct words in the list`);
    // Read from disk: opening the list here would start its spell check before the test that times it.
    const onDisk = readFileSync(join(m.workspace, m.wordList.file), "utf8").split("\n");
    assert.strictEqual(onDisk.length, 56_001, "56,000 lines and the final newline");
  });

  test("hover and the analysis panel answer from a real parse of a corpus file", async () => {
    const planted = m.planted.find((p) => p.word === "சென்றான்");
    assert.ok(planted);
    const doc = await vscode.workspace.openTextDocument(file(planted.file));
    const editor = await vscode.window.showTextDocument(doc);
    const at = new vscode.Position(planted.line, planted.column + 2);
    editor.selection = new vscode.Selection(at, at);
    const hovers = await timed("hover", "hover on சென்றான் in a corpus file", () =>
      vscode.commands.executeCommand<vscode.Hover[]>("vscode.executeHoverProvider", doc.uri, at),
    );
    const text = hoverText(hovers);
    console.log(`[integration] hover text: ${text.replace(/\s+/g, " ").slice(0, 600)}`);
    assert.match(text, /parsed \(\d+\)/, "the hover says the word parsed");
    assert.match(text, /செல்/, "the headword of the root");
    assert.match(text, /go/, "the gloss of the root");
    assert.match(text, /PST/, "the tense gloss");

    await vscode.commands.executeCommand("vern.showAnalysis", { word: "சென்றான்" });
    await until(() => api.lastAnalysis()?.word === "சென்றான்", "the analysis panel", 60_000);
    const analysis = api.lastAnalysis();
    assert.ok((analysis?.analyses.length ?? 0) >= 1, "at least one analysis");
    const morphs = analysis?.analyses[0]?.morphs ?? [];
    assert.ok(morphs.length >= 3, `root, tense and person: ${JSON.stringify(morphs)}`);
    // The picture for docs/walkthroughs: hover then the panel beside the text.
    await vscode.commands.executeCommand("editor.action.showHover");
    // The status bar's warning count in the picture: nothing earlier in the run may leave a warning behind (#391).
    assert.deepStrictEqual(
      vscode.languages
        .getDiagnostics()
        .flatMap(([u, ds]) =>
          ds
            .filter((d) => d.severity === vscode.DiagnosticSeverity.Warning)
            .map((d) => [vscode.workspace.asRelativePath(u), d.source, String(d.code)]),
        ),
      [],
      "no warning before the hover picture",
    );
    await takeScreenshot("hover-tamil-word", { theme: "both", settleMs: 3000 });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  test("morpheme Search for the root செல் finds its forms in the corpus, at the right places, and says what it covered", async () => {
    const state = await timed("search", "root செல் over 3,000 files", async () =>
      vscode.commands.executeCommand<ReturnType<VernApi["searchState"]>>("vern.searchMorphemes", {
        query: `entry:${m.entries.root}`,
      }),
    );
    assert.strictEqual(state?.status, "done", JSON.stringify(state?.error));
    const o = state.outcome;
    assert.ok(o, "an outcome");
    assert.ok(o.files >= 3000, `${o.files} files read`);
    assert.strictEqual(o.readErrors.length, 0, JSON.stringify(o.readErrors));
    assert.strictEqual(o.truncated, 0, "nothing was cut off");
    assert.deepStrictEqual(
      o.omitted,
      { files: 0, oversize: 0, overTotal: 0 },
      "no file was left out",
    );
    assert.ok(o.wordforms > 5000, `${o.wordforms} distinct wordforms were screened`);
    const confirmed = new Map(
      o.hits.filter((h) => h.answer === "confirmed").map((h) => [h.wordform, h]),
    );
    // A search settles every word untraced; a row is traced when the page shows it (#284). Open the page, and the
    // rows it lists get their morph lines.
    // With the page open while the search runs, a screenful (40) of the shown rows may be traced early (#322).
    assert.ok(
      o.hits.filter((h) => h.answer === "confirmed" && !h.untraced).length <= 40,
      "at most a screenful of hits was traced during the search",
    );
    await vscode.commands.executeCommand("vern.searchView.focus");
    await until(
      () =>
        ROOT_FORMS.every(
          (w) =>
            api.searchState().outcome?.hits.find((h) => h.wordform === w)?.untraced === undefined,
        ),
      `the shown rows to be traced (${api.rpcCalls.filter((c) => c === "search.trace").length} trace calls)`,
      120_000,
    );
    for (const w of ROOT_FORMS) {
      const hit = confirmed.get(w);
      assert.ok(hit, `${w} is a confirmed use of செல்`);
      assert.ok(
        hit.analyses.some((a) => a.morphs.some((x) => x.entryId.toLowerCase() === m.entries.root)),
        `an analysis of ${w} uses the root`,
      );
      for (const p of m.planted.filter((p) => p.word === w)) {
        assert.ok(
          hit.occurrences.some(
            (occ) =>
              slashes(occ.path).endsWith(p.file) && occ.line === p.line && occ.column === p.column,
          ),
          `${w} is found at ${p.file}:${p.line + 1}`,
        );
      }
    }
    for (const w of ["வருவான்", "பார்த்தான்"]) assert.ok(!confirmed.has(w), `${w} does not use செல்`);
    // The Word and OpenDocument drafts are read as files like the others (#231): a root form on a paragraph is found
    // at that paragraph's number (the docx has an empty paragraph before it, which counts), at its column.
    for (const [draft, column] of [
      [m.office.docx, 0],
      [m.office.odt, m.office.odt.rootColumn],
    ] as const) {
      const hit = confirmed.get(draft.rootWord);
      assert.ok(
        hit?.occurrences.some(
          (occ) =>
            slashes(occ.path).endsWith(draft.file) &&
            occ.line === draft.rootLine &&
            occ.column === column,
        ),
        `${draft.rootWord} is found in ${draft.file} at paragraph ${draft.rootLine + 1}`,
      );
    }
    // Show the results: the other Vern views give the Search view the sidebar's whole height, then come back.
    const others = ["vern.words", "vern.rootFinder", "vern.guide"];
    for (const id of others) await vscode.commands.executeCommand(`${id}.removeView`);
    await vscode.commands.executeCommand("vern.searchView.focus");
    await takeScreenshot("search-root-sel", { theme: "both", settleMs: 3000 });
    await vscode.commands.executeCommand("workbench.action.toggleMaximizedPanel");
    await vscode.commands.executeCommand("vscode.moveViews", {
      viewIds: ["vern.rootFinder"],
      destinationId: "workbench.view.extension.vern",
    });
    await vscode.commands.executeCommand("workbench.view.extension.vern");
    await vscode.commands.executeCommand("workbench.action.decreaseViewSize");
  });

  test("morpheme Search for the suffix ான் finds forms of several roots", async () => {
    // The page is open while this search runs: the rows it shows get their morph lines before the search ends (#322).
    // The other Vern views step aside so the pictures show the Search rows in the sidebar's whole height.
    const others = ["vern.words", "vern.rootFinder", "vern.guide"];
    for (const id of others) await vscode.commands.executeCommand(`${id}.removeView`);
    // Give Search the room, as the search walkthrough does: its view moves to the panel, which is made large, so the
    // pictures show the rows and not a narrow column.
    await vscode.commands.executeCommand("vscode.moveViews", {
      viewIds: ["vern.searchView"],
      destinationId: "workbench.panel.markers",
    });
    await vscode.commands.executeCommand("workbench.action.closeSidebar");
    await vscode.commands.executeCommand("vern.searchView.focus");
    await vscode.commands.executeCommand("workbench.action.toggleMaximizedPanel");
    let early = 0;
    let sawRunning = false;
    // The page asked for traces while the search ran (this search settles in seconds, so the answers can land just after).
    let askedWhileRunning = 0;
    const traceCalls = () => api.rpcCalls.filter((c) => c === "search.trace").length;
    const callsBefore = traceCalls();
    const watch = setInterval(() => {
      const st = api.searchState();
      if (st.status !== "running") return;
      sawRunning = true;
      askedWhileRunning = Math.max(askedWhileRunning, traceCalls() - callsBefore);
      early = Math.max(
        early,
        (st.outcome?.hits ?? []).filter((h) => h.answer === "confirmed" && !h.untraced).length,
      );
    }, 200);
    // A slow search is what the early rows are for (the real one took 96 s): each parse waits 250 ms here, so the
    // search runs for tens of seconds and the traces have the time to land.
    api.slowSearchParses(250);
    const state = await timed("search", "suffix ான் over 3,000 files", async () => {
      const running = vscode.commands.executeCommand<ReturnType<VernApi["searchState"]>>(
        "vern.searchMorphemes",
        { query: `entry:${m.entries.suffix}` },
      );
      let finished = false;
      void running.then(() => {
        finished = true;
      });
      // The picture: the running search with its first rows already carrying their morph lines.
      const give = Date.now() + 240_000;
      while (!finished && early === 0 && Date.now() < give) await sleep(200);
      if (!finished && early > 0)
        await takeScreenshot("search-running-morph-lines", { theme: "both", settleMs: 1500 });
      return running;
    }).finally(() => {
      clearInterval(watch);
      api.slowSearchParses(0);
    });
    assert.strictEqual(state?.status, "done", JSON.stringify(state?.error));
    assert.ok(sawRunning, "the search was seen running");
    console.log(`[integration] rows traced before the search ended: ${early}`);
    assert.ok(early <= 40, `${early} rows traced while the search ran: at most 40`);
    assert.ok(
      early > 0,
      `no row had its morph line before the search ended (the page asked ${askedWhileRunning} times)`,
    );
    await takeScreenshot("search-suffix-rows", { theme: "both", settleMs: 2000 });
    await vscode.commands.executeCommand("workbench.action.toggleMaximizedPanel");
    await vscode.commands.executeCommand("workbench.action.closePanel");
    await vscode.commands.executeCommand("vscode.moveViews", {
      viewIds: ["vern.searchView"],
      destinationId: "workbench.view.extension.vern",
    });
    for (const id of others) await vscode.commands.executeCommand(`${id}.focus`);
    await vscode.commands.executeCommand("workbench.action.decreaseViewSize");
    const confirmed = new Set(
      (state.outcome?.hits ?? []).filter((h) => h.answer === "confirmed").map((h) => h.wordform),
    );
    for (const w of SUFFIX_FORMS) assert.ok(confirmed.has(w), `${w} ends in ான்`);
    assert.ok(!confirmed.has("செல்வாள்"), "செல்வாள் ends in ாள், not ான்");
    assert.ok(confirmed.size >= SUFFIX_FORMS.length, `${confirmed.size} forms use ான்`);
    // The rows the page shows are traced when it opens (#284); the unit tests pin that rows past the first 200 wait.
    const hits = state.outcome?.hits.filter((h) => h.answer === "confirmed") ?? [];
    assert.ok(hits.length > 0, "confirmed hits found");
    await vscode.commands.executeCommand("vern.searchView.focus");
    await until(
      () =>
        api
          .searchState()
          .outcome?.hits.filter((h) => h.answer === "confirmed")
          .every((h) => !h.untraced) === true,
      `the shown rows to be traced (${api.rpcCalls.filter((c) => c === "search.trace").length} trace calls)`,
      120_000,
    );
    assert.ok(api.rpcCalls.includes("search.trace"), "the page asked the host to trace its rows");
    assert.ok(
      api
        .searchState()
        .outcome?.hits.filter((h) => h.answer === "confirmed")
        .every((h) => h.analyses.length > 0),
      "a traced hit has its morph line",
    );
  });

  test("the Root finder counts and proposes from the corpus without freezing, and says what it did", async () => {
    const rf = api.rootFinder;
    await timed("rootFinder", "count and run", async () => {
      await rf.open();
      await rf.run();
    });
    const s = rf.state();
    console.log(
      `[integration] root finder: ${s.availability} ${s.status} matching=${s.matching} tokens=${s.tokens} rows=${s.rows.length} notes=${JSON.stringify(s.notes)} error=${s.error}`,
    );
    assert.strictEqual(s.error, undefined);
    assert.notStrictEqual(s.availability, "no-project");
    assert.ok((s.matching ?? 0) > 0, "it counted the unknown words of the corpus");
    // PanGloss since v0.39.32 (#1080) proposes from one wildcard root per class, so the sample, which has no lexical
    // pattern entry, now gets proposals: the Root finder asks about every unknown word and shows rows.
    assert.strictEqual(s.availability, "ready");
    assert.strictEqual(s.status, "done");
    assert.strictEqual(s.progress.done, s.progress.total, "every matching word was asked about");
    assert.ok(s.rows.length > 0, "the sample's unknown words get proposed roots");
    assert.ok(
      s.rows.every((r) => r.stem !== "" && r.wordCount > 0),
      "every row has a stem and the words it explains",
    );
    // v0.40.0 (#1269): one row per stem with the classes that fit it, best first; the row's own class is the first.
    assert.ok(
      s.rows.every((r) => r.classes.length > 0 && r.classes[0]?.id === r.classId),
      "every row lists its ranked classes, the first being its class",
    );
    assert.ok(
      s.rows.every((r) => new Set(r.classes.map((c) => c.id)).size === r.classes.length),
      "a row lists each class once",
    );
    console.log(
      `[integration] root finder rows with more than one class: ${s.rows.filter((r) => r.classes.length > 1).length} of ${s.rows.length}`,
    );
    assert.ok(
      !s.notes.some((n) => n.includes("can't propose roots")),
      `a grammar with no lexical pattern entry can propose now: ${JSON.stringify(s.notes)}`,
    );
    // The rows: each stem with its best class and "also ..." for the other classes PanGloss ranked.
    // The Root finder moves to the large panel for the picture (the sidebar is narrow), then goes back to Vern.
    await vscode.commands.executeCommand("vscode.moveViews", {
      viewIds: ["vern.rootFinder"],
      destinationId: "workbench.panel.markers",
    });
    await vscode.commands.executeCommand("workbench.action.closeSidebar");
    await vscode.commands.executeCommand("vern.rootFinder.focus");
    await vscode.commands.executeCommand("workbench.action.toggleMaximizedPanel");
    await sleep(2500);
    await takeScreenshot("root-finder-classes", { theme: "both", settleMs: 3000 });
    await vscode.commands.executeCommand("workbench.action.toggleMaximizedPanel");
    await vscode.commands.executeCommand("vscode.moveViews", {
      viewIds: ["vern.rootFinder"],
      destinationId: "workbench.view.extension.vern",
    });
    await vscode.commands.executeCommand("workbench.view.extension.vern");
  });

  test("spell check reads Markdown and USFM files like plain text, with the markup left alone (#224)", async () => {
    for (const [kind, rel] of [
      ["Markdown", m.storyMd.file],
      ["USFM", m.storyUsfm.file],
    ] as const) {
      const doc = await vscode.workspace.openTextDocument(file(rel));
      await vscode.window.showTextDocument(doc);
      await timed("spell", `the short passage as ${kind}`, async () => {
        await until(
          () => api.spellStatusText() === "$(check) Spell: on",
          `${kind}: Spell: on`,
          120_000,
        );
      });
      const found = api.spellFindings(doc.uri);
      assert.deepStrictEqual(
        found.map((f) => f.word),
        [m.wordList.misspelling],
        `${kind}: only the misspelling is marked, not the markup`,
      );
      const f = found[0];
      assert.strictEqual(
        doc.getText().slice(f?.start, f?.end),
        m.wordList.misspelling,
        `${kind}: the mark sits on the word in the file`,
      );
      if (kind === "Markdown")
        await takeScreenshot("spell-markdown", { theme: "both", settleMs: 3000 });
      else await takeScreenshot("spell-usfm", { theme: "both", settleMs: 3000 });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    }
  });

  test("English prose in a .ts file and a .json file is not spell checked: no findings, not a vernacular document (#224)", async () => {
    for (const rel of m.notTextFiles) {
      const doc = await vscode.workspace.openTextDocument(file(rel));
      await vscode.window.showTextDocument(doc);
      await sleep(3000);
      assert.deepStrictEqual(api.spellFindings(doc.uri), [], `${rel}: no findings`);
      assert.match(
        api.spellStatusText(),
        /Spell: off/,
        `${rel}: the status says spell check is off`,
      );
      assert.strictEqual(
        vscode.languages.getDiagnostics(doc.uri).length,
        0,
        `${rel}: no squiggles`,
      );
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    }
  });

  test("a 56,000-line Markdown file is spell checked in full and the extension host stays free while it is read (#253)", async () => {
    const doc = await vscode.workspace.openTextDocument(file(m.wordListMd.file));
    assert.strictEqual(
      doc.lineCount > 56_000,
      true,
      "56,000 lines and the blank lines between paragraphs",
    );
    // This test runs in the extension host: a timer that fires late is a host that was busy.
    let worst = 0;
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      worst = Math.max(worst, now - last - 20);
      last = now;
    }, 20);
    try {
      await vscode.window.showTextDocument(doc);
      const lastLine = doc.lineAt(doc.lineCount - 2);
      const lastStart = doc.offsetAt(lastLine.range.start);
      await timed("spell", "56,000 lines of Markdown", async () => {
        await until(
          () =>
            api.spellFindings(doc.uri).some((f) => f.start >= lastStart) &&
            api.spellStatusText().startsWith("$(check) Spell: "),
          "the last paragraph found and the check over",
          400_000,
        );
      });
    } finally {
      clearInterval(timer);
    }
    console.log(
      `[integration] longest host block while reading the 56,000-line Markdown file: ${worst} ms`,
    );
    appendFileSync(
      join(resultsDir, "integration-timings.txt"),
      `${worst} ms\tlongest host block, Markdown 56k\n`,
    );
    const found = api.spellFindings(doc.uri);
    assert.strictEqual(
      found.at(-1)?.word,
      m.wordList.misspelling,
      "the sentinel on the last line is marked",
    );
    assert.ok(found.length > 5_000, `${found.length} findings`);
    // The reader read the whole file in one piece before #253, holding the host for over a second at this size
    // (1,218 ms on the CI runner with the parts switched off, 1,225 ms measured locally on 2.5 MB; the limit was 1,500 and passed that), so this limit proves the parts. CI measured 735 ms with them (other host work included).
    assert.ok(
      worst < HOST_BLOCK_LIMIT_MS,
      `the host was blocked for ${worst} ms (limit ${HOST_BLOCK_LIMIT_MS})`,
    );
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  test("a 56,000-line word list is spell checked in full: every finding is counted, the squiggles follow the view and Next misspelling reaches the last line (#283)", async () => {
    const doc = await vscode.workspace.openTextDocument(file(m.wordList.file));
    const editor = await vscode.window.showTextDocument(doc);
    const last = doc.lineAt(m.wordList.lines - 1);
    const lastStart = doc.offsetAt(last.range.start);
    const lastLine = m.wordList.lines - 1;
    // Not before the last line is found and the status says the check is over: the document was never opened
    // before this test, so this is the whole check, start to finish.
    await timed("spell", "56,000 lines, about 9,000 distinct words", async () => {
      await until(
        () =>
          api.spellFindings(doc.uri).some((f) => f.start >= lastStart) &&
          api.spellStatusText().startsWith("$(check) Spell: "),
        "the last line found and the check over for the whole list",
        400_000,
      );
    });
    const findings = api.spellFindings(doc.uri);
    assert.strictEqual(last.text, m.wordList.misspelling, "the sentinel is the last line");
    const atEnd = findings.filter((f) => f.start >= doc.offsetAt(last.range.start));
    assert.strictEqual(atEnd.length, 1, "exactly the last line is marked");
    assert.strictEqual(atEnd[0]?.word, m.wordList.misspelling);
    assert.strictEqual(atEnd[0]?.status, "misspelled");
    // The grammar knows many of the list's words: marking everything would be as useless as marking nothing.
    assert.ok(findings.length > 0, "some words of the list are not in the grammar");
    const third = doc.offsetAt(new vscode.Position(Math.floor(m.wordList.lines / 3), 0));
    for (const [from, to] of [
      [0, third],
      [third, 2 * third],
      [2 * third, lastStart],
    ] as const) {
      assert.ok(
        findings.some((f) => f.start >= from && f.start < to),
        `a word is marked between offsets ${from} and ${to}: no part of the document was skipped`,
      );
    }
    assert.ok(
      findings.length < m.wordList.lines * 0.9,
      `${findings.length} of 56,000 lines marked`,
    );
    assert.ok(
      findings.length > 5_000,
      `${findings.length} findings: more than the 900 Vern gives VS Code`,
    );

    // The status says the true total, whatever VS Code is given.
    assert.strictEqual(
      api.spellStatusText(),
      `$(check) Spell: ${findings.length.toLocaleString("en")} words not recognized`,
    );
    // About 1 line in `lines / findings` is unknown: the language item must say so and never read 100% (#230).
    await until(
      () => /of words known/.test(api.languageStatusText()),
      "the language item to say how many words were known",
      120_000,
    );
    const known = Number(/(\d+)% of words known/.exec(api.languageStatusText())?.[1]);
    const expected = Math.floor((1 - findings.length / m.wordList.lines) * 100);
    assert.ok(
      Math.abs(known - expected) <= 2 && known < 100,
      `the item says ${known}% known, the findings say about ${expected}%`,
    );
    assert.doesNotMatch(api.languageStatusText(), /100%/);
    // VS Code is given a window of at most 900 findings (the extension host keeps only the first 1,000 per file, extHostDiagnostics.ts, and getDiagnostics is the untruncated host side, so the published count is what must stay under that), the one around what the
    // editor shows: at the top there are marks for the top and none for line 56,000.
    const marked = () => vscode.languages.getDiagnostics(doc.uri);
    const onLine = (line: number) => marked().some((d) => d.range.start.line === line);
    assert.ok(marked().length <= 900, `${marked().length} diagnostics, at most 900`);
    assert.ok(marked().length > 800, `${marked().length} diagnostics: the window is full`);
    assert.ok(
      marked().some((d) => d.range.start.line < 100),
      "the top of the list is marked while the editor shows the top",
    );
    assert.ok(
      !onLine(lastLine),
      "the last line is outside the window while the editor shows the top",
    );
    assert.strictEqual(api.spellMarked(doc.uri), marked().length);
    assert.ok(
      api.spellMarked(doc.uri) < 1000,
      "fewer than the 1,000 per file the extension host keeps",
    );

    // Scroll to the end: the window follows and the last line gets its squiggle.
    editor.revealRange(last.range, vscode.TextEditorRevealType.AtTop);
    await until(() => onLine(lastLine), "a diagnostic on the last line after scrolling", 20_000);
    assert.ok(marked().length <= 900, `${marked().length} diagnostics, at most 900`);
    assert.ok(!marked().some((d) => d.range.start.line < 100), "the top left the window");
    assert.strictEqual(api.spellFindings(doc.uri).length, findings.length, "no finding was lost");

    // Cursor inside the last word, hover open: the squiggle and the message are in the picture, with the total in the status.
    const inWord = last.range.start.translate(0, 2);
    editor.selection = new vscode.Selection(inWord, inWord);
    editor.revealRange(last.range, vscode.TextEditorRevealType.InCenter);
    await sleep(3000);
    await vscode.commands.executeCommand("editor.action.showHover");
    await takeScreenshot("spell-56k-last-line", { theme: "both", settleMs: 3500 });

    // Next misspelling steps past the window: from the top to the first finding, from the middle to the next one down,
    // and from just above the end down to the last line.
    const lineOf = (f: { start: number }) => doc.positionAt(f.start).line;
    const at = (line: number) => {
      const p = new vscode.Position(line, 0);
      editor.selection = new vscode.Selection(p, p);
    };
    at(0);
    const first = await vscode.commands.executeCommand<{ start: number } | undefined>(
      "vern.spell.nextMisspelling",
    );
    assert.ok(first, "Next misspelling from the top finds a word");
    // The cursor is at offset 0: a word starting there is the one under the cursor, so Next goes to the one after it.
    const expectedFirst = findings.find((f) => f.start > 0);
    assert.strictEqual(
      first.start,
      expectedFirst?.start,
      "the first word not recognized after the cursor",
    );
    assert.strictEqual(editor.selection.start.line, lineOf(first));

    const middle = Math.floor(m.wordList.lines / 2);
    at(middle);
    const mid = await vscode.commands.executeCommand<{ start: number } | undefined>(
      "vern.spell.nextMisspelling",
    );
    assert.ok(
      mid && lineOf(mid) >= middle,
      `Next from line ${middle} is at line ${mid && lineOf(mid)}`,
    );
    assert.strictEqual(editor.selection.start.line, lineOf(mid), "the cursor went there");
    await until(() => onLine(lineOf(mid)), "the window to move to the word Next went to", 20_000);
    assert.ok(marked().length <= 900);

    at(lastLine - 200);
    let line = -1;
    for (let i = 0; i < 300 && line < lastLine; i++) {
      const f = await vscode.commands.executeCommand<{ start: number } | undefined>(
        "vern.spell.nextMisspelling",
      );
      assert.ok(f, "Next misspelling found a word");
      line = lineOf(f);
    }
    assert.strictEqual(line, lastLine, "stepping with Next reaches line 56,000");
    assert.strictEqual(editor.selection.start.line, lastLine);

    // Past the last word it starts again at the first; Previous from the top comes to the last line.
    const wrapped = await vscode.commands.executeCommand<{ start: number } | undefined>(
      "vern.spell.nextMisspelling",
    );
    assert.strictEqual(
      wrapped?.start,
      findings[0]?.start,
      "Next after the last word wraps to the first",
    );
    const back = await vscode.commands.executeCommand<{ start: number } | undefined>(
      "vern.spell.previousMisspelling",
    );
    assert.strictEqual(
      back && lineOf(back),
      lastLine,
      "Previous from the first word wraps to the last line",
    );
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  test("the sample's Guide opens as a Guide, from the project and from a file, and the preview renders it", async () => {
    await timed("guide", "list, open, preview", async () => {
      const nodes = api.guide.nodes();
      assert.ok(nodes.length > 0, "the project has Guide records");
      const uri = await vscode.commands.executeCommand<string>("vern.guide.open", {
        id: nodes[0]?.id,
      });
      assert.ok(uri?.startsWith("vern-guide:"), `got ${uri}`);

      const doc = await vscode.workspace.openTextDocument(file(m.guide));
      assert.strictEqual(doc.languageId, "fwmd");
      assert.ok(doc.getText().startsWith("---\nfwmd: 1\n"));
      // The pinned sample's Guide is 1,647 lines: a truncated read cannot pass.
      assert.ok(m.guideLines >= 1648, `the fixture Guide has ${m.guideLines} lines`);
      assert.strictEqual(doc.lineCount, m.guideLines, "the whole Guide file was read");
      await vscode.window.showTextDocument(doc);
      await vscode.commands.executeCommand("vern.guide.openPreview");
      await until(
        () => api.guide.rpcCalls.includes("guide.current"),
        "the preview to ask for the document",
        60_000,
      );
      const headings = api.guide.lastPreview()?.document.blocks.filter((b) => b.kind === "heading");
      console.log(`[integration] guide preview headings: ${headings?.length}`);
      assert.ok(
        (headings?.length ?? 0) >= 100,
        `${headings?.length} headings rendered of about 128`,
      );
    });
    await takeScreenshot("guide-preview", { theme: "light", settleMs: 3000 });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  test("gloss fences in a real-sized Guide: the sample's Guide converted, 60 more glosses, read with no error, round-tripped, drawn in the Guide view and the live editor (#317)", async () => {
    const dir = join(m.workspace, "guide-gloss");
    mkdirSync(dir, { recursive: true });
    try {
      // The sample's own Guide still has the old {.interlinear} div; motif-cli converts it, so the test converts a copy.
      const original = readFileSync(join(m.workspace, m.guide), "utf8");
      const old = [...original.matchAll(/::: \{\.interlinear\}\n([\s\S]*?)\n:::/g)];
      assert.ok(old.length >= 2, `the sample Guide has ${old.length} old examples`);
      const strip = (v: string) => v.replace(/\[([^\]]*)\]\{\.v\}/g, "$1");
      const converted = original.replace(
        /::: \{\.interlinear\}\n([\s\S]*?)\n:::/g,
        (_all, body: string) => {
          const d = new Map(
            body
              .split("\n")
              .map((l) => [l.split(":")[0]?.trim(), strip(l.slice(l.indexOf(":") + 1).trim())]),
          );
          return [
            "```{.gloss}",
            `\\tx-ta  ${d.get("word")}`,
            `\\mb-ta  ${d.get("morphemes")}`,
            `\\ge-en  ${d.get("gloss")}`,
            `\\ft-en  ${d.get("translation")}`,
            "```",
          ].join("\n");
        },
      );
      assert.ok(!converted.includes("{.interlinear}"), "every old example is converted");
      // Dozens of glosses: 60 sections, each with a gloss and an example group of two, on tam words that parse.
      const front = [
        "---",
        "fwmd: 1",
        "vernacular: ta",
        "analysis: en",
        "writing-systems:",
        "  ta:",
        "    font: Noto Sans Tamil",
        "  en:",
        "    font: Charis SIL",
        "---",
        "",
      ];
      // What the real engine says about two words, so the planted examples need no guessing: the root of சென்றான்
      // (headword and gloss) and a morpheme that belongs to another word, வருவான்.
      const analysisOf = async (word: string) => {
        await vscode.commands.executeCommand("vern.showAnalysis", { word });
        await until(() => api.lastAnalysis()?.word === word, `the analysis of ${word}`, 60_000);
        return api.lastAnalysis()?.analyses[0]?.morphs ?? [];
      };
      // One word each in mb and ge: no spaces or hyphens inside a morpheme or a gloss.
      const plain = (v: string) =>
        v
          .trim()
          .replace(/^[-=]+|[-=]+$/g, "")
          .replace(/[\s\-=]+/g, ".");
      const rawRoot = (await analysisOf("சென்றான்"))[0];
      console.log(`[integration] gloss root morph: ${JSON.stringify(rawRoot)}`);
      const rootMorph = rawRoot && {
        headword: plain(rawRoot.headword),
        gloss: plain(rawRoot.gloss),
      };
      assert.ok(
        rootMorph?.headword && rootMorph.gloss,
        `a root with a gloss: ${JSON.stringify(rootMorph)}`,
      );
      const other = (await analysisOf("வருவான்")).find(
        (x) => plain(x.headword) !== rootMorph.headword,
      );
      console.log(`[integration] gloss other morph: ${JSON.stringify(other)}`);
      assert.ok(other?.headword && other.gloss, "a morpheme of another word");
      const otherMorph = { headword: plain(other.headword), gloss: plain(other.gloss) };
      // Planted, one of each: an unknown morpheme at the top gloss of section 10, an analysis that differs in member b
      // of section 20's group, a word that does not parse in member a of section 40's group.
      const plant: Record<string, { tx?: string; mb: string; ge: string }> = {
        "ex-10": { mb: "xyzzy", ge: "thing" },
        "ex-20b": { mb: otherMorph.headword, ge: otherMorph.gloss },
        "ex-40a": { tx: m.wordList.misspelling, mb: rootMorph.headword, ge: rootMorph.gloss },
      };
      const sections = Array.from({ length: 60 }, (_, i) => {
        const w = ROOT_FORMS[i % ROOT_FORMS.length] as string;
        const gloss = (id: string) => {
          const p = plant[id];
          return [
            `\`\`\`{.gloss #${id}}`,
            `\\tx-ta  ${p?.tx ?? w}`,
            `\\mb-ta  ${p?.mb ?? rootMorph.headword}`,
            `\\ge-en  ${p?.ge ?? rootMorph.gloss}`,
            `\\ft-en  he went`,
            "```",
          ].join("\n");
        };
        return [
          `## Section ${i + 1}`,
          "",
          `Example ${i + 1} is in the list below.`,
          "",
          gloss(`ex-${i + 1}`),
          "",
          `::: {.example #grp-${i + 1}}`,
          "",
          gloss(`ex-${i + 1}a`),
          "",
          gloss(`ex-${i + 1}b`),
          "",
          ":::",
          "",
          `See [(${2 * i + 1})](#ex-${i + 1}).`,
          "",
        ].join("\n");
      });
      const real = [...front, ...sections].join("\n");
      const realFile = join(dir, "glosses.fw.md");
      writeFileSync(realFile, real);
      const convertedFile = join(dir, "sample-converted.fw.md");
      writeFileSync(convertedFile, converted);

      await timed("guide", "gloss fences: read, round trip, preview", async () => {
        const { parse, readGuide, serialize, glossBlocks } = await import("@vern/fwmd");
        for (const [name, text, glosses] of [
          ["generated", real, 180],
          ["converted sample", converted, old.length],
        ] as const) {
          // The sample is a whole-Guide export (one record per section): readGuide reads it as one Guide.
          const doc =
            name === "generated"
              ? parse(text, {})
              : readGuide(text, {
                  exportProject: { analysis: "en", vernacular: "ta", writingSystems: {} },
                }).document;
          assert.deepStrictEqual(
            // The sample's own Guide has unmarked {.v} spans (no front-matter vernacular): not what this test is about.
            doc.findings
              .filter(
                (f) =>
                  f.severity === "error" &&
                  (name === "generated" || f.id.startsWith("fwmd.gloss.")),
              )
              .map((f) => f.id),
            [],
            `${name} reads with no error`,
          );
          assert.strictEqual(
            glossBlocks(doc).length >= glosses,
            true,
            `${name}: ${glossBlocks(doc).length} glosses`,
          );
          if (name === "generated")
            assert.strictEqual(serialize(doc), text, `${name} round-trips byte for byte`);
          assert.ok(
            doc.findings.every((f) => !f.id.startsWith("fwmd.gloss.")),
            `${name}: no gloss finding`,
          );
        }
        assert.ok(real.split("\n").length > 900, "the generated Guide is hundreds of lines");

        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(realFile));
        assert.strictEqual(doc.languageId, "fwmd");
        await vscode.window.showTextDocument(doc);
        await vscode.commands.executeCommand("vern.guide.openPreview");
        await until(
          () =>
            (api.guide.lastPreview()?.document.blocks.filter((b) => b.kind === "gloss").length ??
              0) > 0,
          "the preview to hold the gloss blocks",
          60_000,
        );
        const blocks = api.guide.lastPreview()?.document.blocks ?? [];
        assert.strictEqual(blocks.filter((b) => b.kind === "gloss").length, 60);
        assert.strictEqual(blocks.filter((b) => b.kind === "example").length, 60);

        // The Guide's engine checks on the real-sized Guide, against the pinned PanGloss: exactly the three planted
        // findings, each on its line and word, and nothing from the other 177 glosses.
        const report = await vscode.commands.executeCommand<GuideRunReport>(
          "vern.guide.run",
          doc.uri,
        );
        assert.strictEqual(report?.state, "ran");
        const wanted = [
          "vern.guide.interlinear-not-parsing",
          "guide.interlinear-unknown-morpheme",
          "vern.guide.interlinear-analysis-differs",
        ];
        const found = () =>
          vscode.languages
            .getDiagnostics(doc.uri)
            .filter((d) => typeof d.code === "string" && /guide\.interlinear-/.test(d.code))
            .map((d) => ({
              code: d.code as string,
              line: d.range.start.line,
              word: doc.getText(d.range),
            }))
            .sort((x, y) => x.line - y.line);
        await until(
          () => wanted.every((c) => found().some((f) => f.code === c)),
          "the three planted gloss findings",
          120_000,
        );
        const lines = real.split("\n");
        const at = (id: string, tier: number) =>
          lines.findIndex((l) => l.includes(`#${id}}`)) + tier;
        assert.deepStrictEqual(found(), [
          { code: "guide.interlinear-unknown-morpheme", line: at("ex-10", 2), word: "xyzzy" },
          {
            code: "vern.guide.interlinear-analysis-differs",
            line: at("ex-20b", 1),
            word: ROOT_FORMS[19 % ROOT_FORMS.length] as string,
          },
          {
            code: "vern.guide.interlinear-not-parsing",
            line: at("ex-40a", 1),
            word: m.wordList.misspelling,
          },
        ]);
      });
      await takeScreenshot("gloss-guide-view", { theme: "both", settleMs: 3000 });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");

      await vscode.commands.executeCommand(
        "vscode.openWith",
        vscode.Uri.file(realFile),
        "vern.fwmdLive",
      );
      await takeScreenshot("gloss-live-editor", { theme: "both", settleMs: 4000 });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");

      // #330, #331, #333: a gloss in a list item is part of the item, every card carries the Guide's number, and the
      // export writes the examples as Pandoc example lists (same numbers, same pointers).
      const { parse: parseGuide, glossBlocks: glossesOf } = await import("@vern/fwmd");
      const firstGloss = /```\{\.gloss[^\n]*\n[\s\S]*?\n```/.exec(real)?.[0] ?? "";
      assert.ok(firstGloss !== "", "the generated Guide has a gloss to copy");
      const numbered = join(dir, "numbered.fw.md");
      const fmEnd = real.indexOf("\n---\n", 4) + 5;
      writeFileSync(
        numbered,
        `${real.slice(0, fmEnd)}\n- An item with an example:\n\n  ${firstGloss
          .replace(/#[\w-]+/, "#in-item")
          .split("\n")
          .join("\n  ")}\n\nSee [(1)](#in-item).\n${real.slice(fmEnd)}`,
      );
      const numberedDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(numbered));
      await vscode.window.showTextDocument(numberedDoc);
      await until(
        () =>
          !vscode.languages
            .getDiagnostics(numberedDoc.uri)
            .some((d) => d.code === "fwmd.syntax.unsupported-markup"),
        "no unsupported-markup problem for the gloss in the list item",
        30_000,
      );
      assert.ok(
        glossesOf(parseGuide(numberedDoc.getText(), {})).some((g) => g.item !== undefined),
        "the gloss in the list item is read into the item",
      );
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand(
        "vscode.openWith",
        vscode.Uri.file(numbered),
        "vern.fwmdLive",
      );
      await takeScreenshot("gloss-live-numbered", { theme: "both", settleMs: 4000 });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.window.showTextDocument(numberedDoc);
      const exported = await vscode.commands.executeCommand<string>("vern.guide.exportExamples");
      assert.ok(exported?.endsWith("numbered.pandoc.md"));
      const pandoc = readFileSync(exported, "utf8");
      assert.ok(pandoc.includes("(@in-item)"), "the list item's example is an example item");
      assert.ok(pandoc.includes("See (@in-item)."), "the pointer is a Pandoc pointer");
      await takeScreenshot("gloss-export", { theme: "both", settleMs: 3000 });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("spell check of a Guide with lang= spans: only the Tamil spans are checked, unmarked text and other languages are left alone (#316)", async () => {
    const dir = join(m.workspace, "guide-lang");
    mkdirSync(dir, { recursive: true });
    const guide = join(dir, "mixed.fw.md");
    const [first, second, third] = m.story.lines as [string, string, string];
    writeFileSync(
      guide,
      [
        "---",
        "fwmd: 1",
        "vernacular: ta",
        "analysis: en",
        "writing-systems:",
        "  ta:",
        "    font: Noto Sans Tamil",
        "  en:",
        "    font: Charis SIL",
        "  ar:",
        "    font: Noto Naskh Arabic",
        "    direction: rtl",
        "---",
        "",
        "# A mixed page",
        "",
        `This English note has [${first.replace(".", "")}]{lang=ta}, a typo [${m.wordList.misspelling}]{.v} and unmarked words like qzxv.`,
        "",
        "::: {lang=ar dir=rtl}",
        "",
        "مرحبا بالعالم",
        "",
        ":::",
        "",
        `[${third.replace(".", "")}]{lang=ta} and [a plain English span]{lang=en} and [${second.split(" ")[0]}]{.a}.`,
        "",
        // A few hundred lines of the same mixed spans: Tamil words that are known, English notes with no language
        // marked, an Arabic block with no grammar. Only the first typo above is a misspelling.
        ...Array.from({ length: 60 }, (_, i) => [
          `## Section ${i + 1}`,
          "",
          `Notes for section ${i + 1} are plain English with no language marked: [${first.replace(".", "")}]{lang=ta} and [${third.replace(".", "")}]{.v}.`,
          "",
          "::: {lang=ar dir=rtl}",
          "",
          "مرحبا بالعالم",
          "",
          ":::",
          "",
          `[${third.replace(".", "")}]{lang=ta} and [an English span]{lang=en}.`,
          "",
        ]).flat(),
      ].join("\n"),
    );
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(guide));
    await vscode.window.showTextDocument(doc);
    await until(() => api.spellStatusText().includes("Spell: on"), "Spell: on", 120_000);
    const words = api.spellFindings(doc.uri).map((f) => f.word);
    assert.deepStrictEqual(words, [m.wordList.misspelling], "only the Tamil typo is marked");
    await takeScreenshot("spell-fwmd-lang", { theme: "both", settleMs: 3000 });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    rmSync(dir, { recursive: true, force: true });
  });

  test("suggest refused: PanGloss answers bad_request, the lightbulb is empty and one warning says why (#301)", async function () {
    if (process.platform === "win32") return this.skip(); // the stand-in PanGloss is a node script with a shebang
    const proxy = resolve(__dirname, "../../test/fixtures/refusing-suggest-pangloss.mjs");
    process.env.VERN_REAL_PANGLOSS = bin;
    await setSetting("pangloss.path", proxy);
    try {
      const doc = await vscode.workspace.openTextDocument(file(m.story.file));
      const editor = await vscode.window.showTextDocument(doc);
      await until(
        () => api.spellFindings(doc.uri).some((f) => f.word === m.wordList.misspelling),
        "the misspelling to be marked by the stand-in PanGloss",
        120_000,
      );
      const at = new vscode.Position(m.story.misspellingLine, m.story.misspellingColumn + 1);
      editor.selection = new vscode.Selection(at, at);
      await vscode.commands.executeCommand("editor.action.quickFix");
      // The warning is shown and the same line logged in one step: the output trace proves the refusal was surfaced.
      await until(
        () => api.outputTrace().some((l) => l.includes("PanGloss refused the suggest request")),
        "the refusal to be logged and shown",
        30_000,
      );
      await takeScreenshot("suggest-refused", {
        theme: "light",
        settleMs: 3000,
        keepNotifications: true,
      });
    } finally {
      await setSetting("pangloss.path", bin as string);
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    }
  });

  test("a downloaded sample stays in Pick FieldWorks Project after its message is gone (#296)", async () => {
    // The sample lands where "Vern: Download sample grammar" puts it by default: extension storage.
    const storage = join(api.globalStorage, "samples");
    const installed = await ensureTamSample(storage);
    const rows = await api.projectChoices();
    const sample = rows.find((r) => r.path === installed.project);
    assert.ok(sample, `the sample is listed: ${JSON.stringify(rows)}`);
    assert.strictEqual(sample.sample, true, "and marked as a sample grammar");
    assert.strictEqual(sample.name, "tam");
    // The picker shows the real rows; a toast has nothing to do with it.
    await vscode.commands.executeCommand("notifications.clearAll");
    const picking = vscode.commands.executeCommand("vern.pickProject");
    await sleep(1500);
    await takeScreenshot("pick-project-sample", { theme: "light", settleMs: 1500 });
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    await picking;
    rmSync(storage, { recursive: true, force: true });
    assert.ok(
      !(await api.projectChoices()).some((r) => r.sample),
      "with the download gone the row is gone",
    );
  });

  test("a plain word that matches nothing gets a Search answer that says what can be typed (#297)", async () => {
    const state = await vscode.commands.executeCommand<ReturnType<VernApi["searchState"]>>(
      "vern.searchMorphemes",
      { query: "நான்" },
    );
    assert.strictEqual(state?.status, "error");
    assert.strictEqual(state.error?.code, "no_match");
    // The examples the page shows come from this grammar's own entries.
    const ix = api.getIndex();
    assert.ok(ix);
    const examples = api.searchExamples();
    assert.ok(examples && examples.length > 0, "the tam grammar offers examples");
    for (const e of examples) {
      assert.ok(ix.entry(e.id), `example ${e.form} is an entry of the tam grammar`);
      assert.match(e.form, /[஀-௿]/, `${e.form} is Tamil`);
      assert.ok(e.gloss && e.category, `${e.form} has a meaning and a category`);
    }
    const before = api.rpcCalls.length;
    // Give Search the room, as the search walkthrough does: its view moves to the panel, which is made large.
    await vscode.commands.executeCommand("vscode.moveViews", {
      viewIds: ["vern.searchView"],
      destinationId: "workbench.panel.markers",
    });
    await vscode.commands.executeCommand("workbench.action.closeSidebar");
    await vscode.commands.executeCommand("vern.searchView.focus");
    // The page asks for its examples only when it draws the "nothing matches" answer.
    await until(
      () => api.rpcCalls.slice(before).includes("search.entries"),
      "the Search page to ask for examples",
      60_000,
    );
    await vscode.commands.executeCommand("workbench.action.toggleMaximizedPanel");
    await sleep(2500);
    await takeScreenshot("search-nothing-matches", { theme: "light", settleMs: 2500 });
  });

  test("the Words view's Unknown group lists every unrecognized word of the folder with its tokens and files, and its quick fixes work (#280)", async () => {
    // The folder read directly, without the Words view: the same extractor and the same PanGloss word splitter vern
    // uses, applied to every file under the workspace (dot folders such as .pangloss are not read), tokens and files
    // per word.
    const direct = new Map<string, Map<string, number>>();
    // Only the Tamil spans count, as for the view: unmarked text in a .fw.md file is in no language, and only its
    // lang=ta spans (a `{.v}` with no `vernacular:` in the front matter is in none either) are Tamil.
    const tamil = vernacularFilter(["ta"], (f) =>
      f.path.endsWith(".fw.md") ? {} : { default: "ta" },
    );
    const reader = new ServeEngine({ command: bin as string, readyTimeoutMs: 120_000 });
    try {
      assert.ok(
        (await reader.loadProject(m.project)).ok,
        "the direct reader loads the sample project",
      );
      const sources: SourceFile[] = [];
      const walk = async (rel: string) => {
        for (const e of readdirSync(join(m.workspace, rel), { withFileTypes: true })) {
          if (e.name.startsWith(".")) continue;
          const r = rel === "" ? e.name : `${rel}/${e.name}`;
          if (e.isDirectory()) await walk(r);
          else
            sources.push({
              path: r,
              text: await readSourceText(r, readFileSync(join(m.workspace, r))),
            });
        }
      };
      await walk("");
      for (const x of await extractFiles(sources)) {
        if (!("extraction" in x)) continue;
        const { words, failed } = await wordsOfExtraction(x.file, x.extraction, {
          segmenter: reader,
          vernacular: tamil,
        });
        assert.strictEqual(failed, undefined, `${x.file.path}: segmentation`);
        for (const w of words) {
          const files = direct.get(w.text) ?? new Map<string, number>();
          files.set(x.file.path, (files.get(x.file.path) ?? 0) + 1);
          direct.set(w.text, files);
        }
      }
    } finally {
      await reader.dispose();
    }

    await vscode.commands.executeCommand("vern.words.focus");
    await timed("words", "the Words view reads and checks the folder", async () => {
      await until(() => api.wordsView().status === "done", "the Words view", 300_000);
    });
    const unknownOf = () =>
      api
        .wordsView()
        .languages.flatMap((l) =>
          l.groups.filter((g) => g.key === "unknown").map((g) => ({ l, g })),
        )
        .find(({ g }) => g.words.some((w) => w.word === m.unknown[0]?.word));
    const found = unknownOf();
    assert.ok(found, "the planted unknown words are in an Unknown group");
    const project = found.l.project;
    assert.ok(project, "the unknown words belong to the tam project");

    // The prescreen sends no foreign-script word to PanGloss (#282), yet they all still show, counted, in the Other
    // language group: the fixture's English words are in it, each with the tokens and files of a direct read.
    const otherLanguage = found.l.groups.find((g) => g.key === "other-language");
    const english = [...direct.keys()].filter((w) => /^[A-Za-z]+$/.test(w));
    assert.ok(english.length > 0, "the corpus has English words");
    for (const w of english) {
      const row = otherLanguage?.words.find((r) => r.word === w);
      assert.ok(row, `${w} is in the Other language group`);
      assert.ok(row.count > 0 && row.files > 0, `${w} has its counts`);
    }

    // Every word the view lists, in every group of the language, has exactly the tokens and files a direct read counts.
    assert.ok(found.g.words.length >= m.unknown.length);
    const differ: string[] = [];
    for (const g of found.l.groups)
      for (const row of g.words) {
        const files = direct.get(row.word);
        const tokens = files ? [...files.values()].reduce((a, b) => a + b, 0) : 0;
        if (row.count !== tokens || row.files !== (files?.size ?? 0)) {
          if (differ.length < 6) {
            const seen = new Map(
              api
                .wordPlaces(project, row.word)
                .map((p) => [p.path.replace(/^workspace\//, ""), p.count]),
            );
            const where = [...new Set([...seen.keys(), ...(files?.keys() ?? [])])]
              .filter((f) => seen.get(f) !== files?.get(f))
              .map((f) => `${f} view ${seen.get(f)} direct ${files?.get(f)}`);
            console.log(`[integration] differs ${row.word}: ${where.join("; ")}`);
          }
          differ.push(
            `${row.word} (${g.key}): view ${row.count} in ${row.files}, direct ${tokens} in ${files?.size ?? 0}`,
          );
        }
      }
    assert.deepStrictEqual(
      differ.slice(0, 20),
      [],
      `${differ.length} words differ from a direct read`,
    );
    // The header says the known share of the whole folder (#354): occurrences, rounded down, over the Accepted and
    // Unknown tokens of every language (other-language and ignored words are left out, as in the language item).
    const tokensOf = (key: string) =>
      api
        .wordsView()
        .languages.flatMap((l) => l.groups.filter((g) => g.key === key))
        .reduce((a, g) => a + g.tokens, 0);
    const knownTokens = tokensOf("accepted");
    const unknownTokens = tokensOf("unknown");
    assert.ok(knownTokens > 0 && unknownTokens > 0, "the corpus has known and unknown tokens");
    const percentKnown = Math.floor((knownTokens / (knownTokens + unknownTokens)) * 100);
    // At the side bar's default width the title and its buttons fill the header, so it carries nothing (#378): the
    // message line is the one place for the share, and it says nothing twice.
    const lead = `${percentKnown}% known`;
    const message = api.wordsMessage() ?? "";
    assert.match(
      message,
      new RegExp(`^${lead}\\. Searched `),
      "the message line leads with the share",
    );
    assert.strictEqual(message.split(lead).length, 2, "the share is said once");
    await takeScreenshot("words-known-share", { theme: "both", settleMs: 2500 });
    // With spell check off there is no percent.
    const spellCfg = vscode.workspace.getConfiguration("vern");
    await spellCfg.update("spell.enabled", false, vscode.ConfigurationTarget.Global);
    try {
      await until(
        () => api.wordsMessage()?.startsWith("spell check is off. ") === true,
        "the message line to say spell check is off",
        30_000,
      );
    } finally {
      await spellCfg.update("spell.enabled", undefined, vscode.ConfigurationTarget.Global);
    }
    await until(
      () => api.wordsMessage()?.startsWith(`${percentKnown}% known. `) === true,
      "the message line to show the share again",
      30_000,
    );

    // The planted words: each planted file is a place, with at least the planted count (the misspelling itself
    // also occurs in the sample's own text, and the exact total is asserted against the direct read above).
    for (const u of m.unknown) {
      const entry: { count: number; files: number } | undefined = found.g.words.find(
        (w) => w.word === u.word,
      );
      assert.ok(
        (entry?.count ?? 0) >= u.tokens && (entry?.files ?? 0) >= u.files.length,
        `${u.word}: at least the planted ${u.tokens} tokens in ${u.files.length} files, got ${entry?.count} in ${entry?.files}`,
      );
      const places = api.wordPlaces(project, u.word);
      for (const f of u.files) {
        const place = places.find((p) => p.path.endsWith(f.file));
        assert.ok(place, `${u.word}: a place for ${f.file}`);
        assert.ok((place?.count ?? 0) >= f.count, `${u.word} in ${f.file}: its count`);
        assert.strictEqual(typeof place?.line, "number", `${u.word} in ${f.file}: a line`);
      }
    }

    // The misspelling in the Word draft is a place of the Words view, at its paragraph (#231); the long draft's
    // words are counted like any file's (the direct read above reads it through the same reader).
    const draftPlace = api
      .wordPlaces(project, m.unknown[0]?.word ?? "")
      .find((p) => p.path.endsWith(m.office.docx.file));
    assert.ok(draftPlace, `${m.unknown[0]?.word} has a place in ${m.office.docx.file}`);
    assert.strictEqual(
      draftPlace.occurrence?.line,
      m.office.docx.paragraphs.findIndex((p) => p.includes(m.unknown[0]?.word ?? "?")),
      "the place is the paragraph's number",
    );
    assert.ok(
      api
        .wordPlaces(project, m.office.odt.rootWord)
        .some((p) => p.path.endsWith(m.office.odt.file)),
      "a word of the OpenDocument draft is a place too",
    );
    // A click on that place opens the draft as Vern's read-only view, at the paragraph and column (#408).
    await vscode.commands.executeCommand("vern.words.open", {
      path: draftPlace.path,
      occurrence: draftPlace.occurrence,
    });
    const opened = vscode.window.activeTextEditor;
    assert.strictEqual(opened?.document.uri.scheme, "vern-draft", "the place opens the draft view");
    assert.ok(opened?.document.uri.path.endsWith(m.office.docx.file));
    assert.strictEqual(
      opened?.selection.start.line,
      draftPlace.occurrence?.line,
      "at its paragraph",
    );
    assert.strictEqual(
      opened?.selection.start.character,
      draftPlace.occurrence?.column,
      "and column",
    );
    assert.strictEqual(
      opened?.document.getText(opened.selection),
      m.unknown[0]?.word,
      "the word of the place is selected",
    );
    await takeScreenshot("draft-place-opened", { theme: "both", settleMs: 2500 });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");

    // A long Word draft is read quickly (#231): 4,000 paragraphs, the time recorded in integration-timings.txt.
    const longDraft = await timed(
      "office",
      `the ${m.office.long.paragraphs}-paragraph draft is read`,
      () => readSourceText(m.office.long.file, readFileSync(join(m.workspace, m.office.long.file))),
    );
    assert.strictEqual(
      longDraft.split("\n").length,
      m.office.long.paragraphs,
      "one line per paragraph",
    );

    // A word with thousands of places lists them at once (#324): the places behind the Words view come back well
    // inside a second, and revealing the word does not hang the extension host.
    const widest = found.l.groups
      .flatMap((g) => g.words.map((row) => ({ g, row })))
      .reduce((a, b) => (b.row.files > a.row.files ? b : a));
    assert.ok(
      widest.row.files >= 1000,
      `the widest word is in ${widest.row.files} files, thousands`,
    );
    const t0 = performance.now();
    const places = api.wordPlaces(project, widest.row.word);
    const listed = performance.now() - t0;
    assert.strictEqual(places.length, widest.row.files, "one place per file");
    assert.ok(
      listed < 1000,
      `${places.length} places listed in ${Math.round(listed)} ms, under 1 s`,
    );
    const t1 = performance.now();
    await vscode.commands.executeCommand("vern.words.reveal", { project, word: widest.row.word });
    const revealed = performance.now() - t1;
    assert.ok(
      revealed < 5000,
      `revealing a word with ${places.length} places took ${Math.round(revealed)} ms`,
    );
    console.log(
      `[integration] ${places.length} places: listed ${Math.round(listed)} ms, revealed ${Math.round(revealed)} ms`,
    );

    // The Word and OpenDocument drafts in the tree: reveal a word of the draft so the picture shows it among its files (#231).
    await vscode.commands.executeCommand("vern.words.reveal", {
      project,
      word: m.office.odt.rootWord,
    });
    await takeScreenshot("words-office-drafts", { theme: "both", settleMs: 2500 });

    // Open the first planted word so the picture shows its files and lines.
    await vscode.commands.executeCommand("vern.words.reveal", {
      project,
      word: m.unknown[0]?.word,
    });
    await takeScreenshot("folder-unknown-words", { theme: "both", settleMs: 2500 });

    // Quick fixes from the group: Ignore word and Add to Word List take a word out of Unknown.
    const nodeOf = (word: string) => ({
      kind: "word",
      project,
      group: "unknown",
      row: found.g.words.find((w) => w.word === word),
    });
    const [, toIgnore, toAdd] = m.unknown;
    assert.ok(toIgnore && toAdd);
    // A planted file of each decided word is open, so its spell marks are there to lose (#324).
    const openDocs: { word: string; uri: vscode.Uri }[] = [];
    for (const u of [toIgnore, toAdd]) {
      const planted = u.files[0];
      assert.ok(planted, `${u.word} has a planted file`);
      const doc = await vscode.workspace.openTextDocument(file(planted.file));
      await vscode.window.showTextDocument(doc, { preview: false });
      openDocs.push({ word: u.word, uri: doc.uri });
    }
    const markedIn = (uri: vscode.Uri, word: string) =>
      api.spellFindings(uri).some((f) => f.word === word);
    await until(
      () => openDocs.every((d) => markedIn(d.uri, d.word)),
      "the open files to mark the words still unknown",
      90_000,
    );
    await vscode.commands.executeCommand("vern.words.ignoreWord", nodeOf(toIgnore.word));
    await vscode.commands.executeCommand("vern.words.addWord", nodeOf(toAdd.word));
    await until(
      () => {
        const now = unknownOf()?.g.words.map((w) => w.word) ?? [];
        return !now.includes(toIgnore.word) && !now.includes(toAdd.word);
      },
      "the decided words to leave Unknown",
      60_000,
    );
    // The spell marks of the open files go with them: Ignore stops marking, Add makes the grammar know the word.
    await until(
      () => openDocs.every((d) => !markedIn(d.uri, d.word)),
      "the open files to stop marking the decided words",
      90_000,
    );
    for (const d of openDocs)
      assert.ok(
        !vscode.languages.getDiagnostics(d.uri).some((x) => x.message.includes(d.word)),
        `${d.word}: no diagnostic is left in ${d.uri.path}`,
      );
    assert.ok(
      unknownOf()?.g.words.some((w) => w.word === m.unknown[0]?.word),
      "the undecided word stays",
    );
  });
  test("a Word draft is spell checked as a read-only view that follows the file and its declared languages, and is never written (#405, #407)", async function () {
    this.timeout(300_000);
    const d = m.drafts;
    const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
    const before = [d.mixed.docx, d.mixed.odt, d.longMarked.docx].map(sha);
    const word = d.longMarked.misspelling;
    const shown = async (path: string) => {
      await vscode.commands.executeCommand("vern.draft.show", vscode.Uri.file(path));
      const editor = vscode.window.activeTextEditor;
      assert.ok(editor, "the view is the active editor");
      assert.strictEqual(editor.document.uri.scheme, "vern-draft");
      return editor;
    };
    const marked = (uri: vscode.Uri) => api.spellFindings(uri).map((f) => f.word);

    for (const [kind, path] of [
      ["docx", d.mixed.docx],
      ["odt", d.mixed.odt],
    ] as const) {
      const editor = await shown(path);
      const doc = editor.document;
      assert.strictEqual(
        doc.getText(),
        d.mixed.paragraphs.join("\n"),
        `${kind}: one line per paragraph`,
      );
      await until(
        () => marked(doc.uri).length > 0,
        `${kind}: the misspelling to be marked`,
        120_000,
      );
      // The English paragraph and the English run inside a Tamil paragraph are in another language: not marked (#407).
      assert.deepStrictEqual(
        marked(doc.uri),
        [m.wordList.misspelling],
        `${kind}: only the Tamil misspelling`,
      );
      assert.ok(
        vscode.languages.getDiagnostics(doc.uri).some((x) => x.source === "Vern spell"),
        `${kind}: the finding is in Problems against the view`,
      );
      if (kind === "docx") {
        const at = new vscode.Position(
          1,
          d.mixed.paragraphs[1]?.indexOf(m.wordList.misspelling) ?? 0,
        );
        const range = doc.getWordRangeAtPosition(at) ?? new vscode.Range(at, at);
        editor.selection = new vscode.Selection(at, at);
        const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
          "vscode.executeCodeActionProvider",
          doc.uri,
          range,
          vscode.CodeActionKind.QuickFix.value,
        );
        assert.ok(
          actions.every((a) => a.edit === undefined),
          "no quick fix tries to edit the read-only view",
        );
        assert.ok(
          !actions.some((a) => a.title.startsWith("Change to")),
          "no Change to entry: it could not apply",
        );
        const copies = actions.filter((a) => a.title.startsWith("Copy suggestion"));
        console.log(
          `[integration] ${copies.length} Copy suggestion entries in the draft's quick fixes`,
        );
        if (copies.length > 0) {
          const arg = copies[0]?.command?.arguments?.[0] as string;
          await vscode.commands.executeCommand("vern.draft.copySuggestion", arg);
          assert.strictEqual(
            await vscode.env.clipboard.readText(),
            arg,
            "the suggestion is on the clipboard",
          );
        }
        assert.ok(
          (await vscode.commands.getCommands(true)).includes("vern.draft.openExternal"),
          "Open in Word or LibreOffice is a command (it cannot move the cursor to a paragraph)",
        );
        await vscode.commands.executeCommand("editor.action.quickFix");
        await takeScreenshot("draft-view-spell", { theme: "both", settleMs: 3000 });
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    }

    // A misspelling PanGloss has suggestions for: the quick fixes are Copy suggestion, never an edit (#405).
    {
      const editor = await shown(d.suggest.docx);
      const doc = editor.document;
      await until(
        () => marked(doc.uri).includes(d.suggest.word),
        "the misspelling to be marked",
        120_000,
      );
      const at = doc.positionAt(
        api.spellFindings(doc.uri).find((f) => f.word === d.suggest.word)?.start ?? 0,
      );
      editor.selection = new vscode.Selection(at, at);
      const range = doc.getWordRangeAtPosition(at) ?? new vscode.Range(at, at);
      // PanGloss prepares its suggestions after the first check: ask again until some arrive.
      let actions: vscode.CodeAction[] = [];
      for (const deadline = Date.now() + 120_000; Date.now() < deadline; await sleep(2000)) {
        actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
          "vscode.executeCodeActionProvider",
          doc.uri,
          range,
          vscode.CodeActionKind.QuickFix.value,
        );
        if (actions.some((x) => x.title.startsWith("Copy suggestion"))) break;
      }
      console.log(`[integration] draft quick fixes: ${actions.map((x) => x.title).join(" | ")}`);
      assert.ok(
        actions.every((a) => a.edit === undefined),
        "no quick fix edits the view",
      );
      const copies = actions.filter((a) => a.title.startsWith("Copy suggestion"));
      assert.ok(copies.length > 0, `Copy suggestion entries for ${d.suggest.word}`);
      const arg = copies[0]?.command?.arguments?.[0] as string;
      await vscode.commands.executeCommand("vern.draft.copySuggestion", arg);
      assert.strictEqual(
        await vscode.env.clipboard.readText(),
        arg,
        "the suggestion is on the clipboard",
      );
      // The quick fix menu is closed to a read-only view (editor.action.quickFix needs a writable editor); the status bar
      // says what was copied for four seconds, so the picture is taken at once.
      await takeScreenshot("draft-copy-suggestion", { theme: "both", settleMs: 300 });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    }

    // Tamil that Word marked en-US (its usual default) is not routed as English: the claim contradicts the script (#407).
    {
      const editor = await shown(d.markedEn.docx);
      const doc = editor.document;
      assert.strictEqual(doc.getText(), d.markedEn.paragraphs.join("\n"));
      await until(() => marked(doc.uri).length > 0, "the Tamil misspelling to be marked", 120_000);
      assert.deepStrictEqual(
        marked(doc.uri),
        [m.wordList.misspelling],
        "Tamil marked en-US is checked as Tamil",
      );
      await until(() => api.draftLanguageStatus() !== "", "the ignored-language status", 30_000);
      assert.strictEqual(
        api.draftLanguageStatus(),
        `${d.markedEn.ignoredRuns} runs' language ignored: Tamil text marked en-US`,
      );
      await takeScreenshot("draft-language-ignored", { theme: "both", settleMs: 3000 });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    }

    // A draft of 4,000 paragraphs is checked in full: the misspelling on the last one is found (#214).
    const long = await timed("spell", "the 4,000-paragraph draft view", async () => {
      const editor = await shown(d.longMarked.docx);
      assert.strictEqual(
        editor.document.lineCount,
        d.longMarked.paragraphs,
        "one line per paragraph",
      );
      await until(
        () => marked(editor.document.uri).includes(word),
        "the last paragraph's misspelling",
        240_000,
      );
      return editor.document;
    });
    const last = long.lineAt(long.lineCount - 1).text.indexOf(word);
    assert.ok(
      api
        .spellFindings(long.uri)
        .some(
          (f) =>
            long.positionAt(f.start).line === long.lineCount - 1 &&
            long.positionAt(f.start).character === last,
        ),
      "the finding is on the last paragraph at its column",
    );
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");

    // The view follows the file when it changes on disk (a Writer saves in Word): swap a longer draft in.
    const live = join(mkdtempSync(join(tmpdir(), "vern-draft-live-")), "live.docx");
    copyFileSync(d.mixed.docx, live);
    const editor = await shown(live);
    await until(
      () => marked(editor.document.uri).length === 1,
      "the first draft to be checked",
      120_000,
    );
    copyFileSync(d.edited.docx, live);
    await until(
      () => editor.document.getText() === d.edited.paragraphs.join("\n"),
      "the view to show the saved draft",
      30_000,
    );
    await until(
      () => marked(editor.document.uri).length === 2,
      "the new paragraph to be checked",
      120_000,
    );
    // Word saves by deleting the file and creating it again: the view must end on the saved draft, not on "gone".
    unlinkSync(live);
    await until(
      () => editor.document.getText().startsWith("Vern cannot show live.docx"),
      "the view to say the draft is gone",
      30_000,
    );
    copyFileSync(d.mixed.docx, live);
    await until(
      () => editor.document.getText() === d.mixed.paragraphs.join("\n"),
      "the view to show the draft created again",
      30_000,
    );
    assert.ok(api.draftWatchers() >= 1, "the open view is watched");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await until(
      () => api.draftWatchers() === 0,
      "the closed view's watcher to be disposed",
      60_000,
    );

    // A draft over Search's file size cap is refused before it is read, in the words of the other refusals.
    await setSetting("search.maxFileSizeMB", 0.001);
    try {
      const bigFile = join(mkdtempSync(join(tmpdir(), "vern-draft-big-")), "big.docx");
      copyFileSync(d.mixed.docx, bigFile);
      const big = await shown(bigFile);
      assert.match(
        big.document.getText(),
        /^Vern cannot show big\.docx: it is [\d.]+ MB, over the limit of 0\.001 MB \(vern\.search\.maxFileSizeMB\)\.$/,
      );
      assert.strictEqual(marked(big.document.uri).length, 0, "a refused draft is not checked");
    } finally {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await setSetting("search.maxFileSizeMB", 10);
    }

    assert.deepStrictEqual(
      [d.mixed.docx, d.mixed.odt, d.longMarked.docx].map(sha),
      before,
      "Vern never wrote a draft",
    );
  });

  test("a grammar changed in FieldWorks shows on the status bar, and one click reloads everything from the new file (#327)", async () => {
    // A COPY of the sample project: never the sample itself, never a real project.
    const copyDir = join(mkdtempSync(join(tmpdir(), "vern-changed-")), "tam");
    cpSync(dirname(m.project), copyDir, { recursive: true });
    const copy = join(copyDir, basename(m.project));
    const word = "சென்றான்";
    const glossesOf = () =>
      (api.lastAnalysis()?.analyses ?? []).flatMap((a) => a.morphs.map((x) => x.gloss));
    const showAnalysis = async (until_: (g: string[]) => boolean, what: string) => {
      await vscode.commands.executeCommand("vern.showAnalysis", { word });
      await until(() => api.lastAnalysis()?.word === word && until_(glossesOf()), what, 90_000);
    };
    const hoverGloss = async () => {
      const planted = m.planted.find((p) => p.word === word);
      assert.ok(planted);
      const doc = await vscode.workspace.openTextDocument(file(planted.file));
      await vscode.window.showTextDocument(doc);
      const at = new vscode.Position(planted.line, planted.column + 2);
      return hoverText(
        await vscode.commands.executeCommand<vscode.Hover[]>(
          "vscode.executeHoverProvider",
          doc.uri,
          at,
        ),
      );
    };

    await vscode.commands.executeCommand("vern.pickProject", { path: copy });
    assert.strictEqual(
      api.grammarChangeStatus(),
      undefined,
      "nothing says the grammar changed yet",
    );
    await showAnalysis((g) => g.includes("go"), "the first analysis, with the gloss go");
    assert.match(await hoverGloss(), /\bgo\b/, "the hover says go before the change");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await takeScreenshot("grammar-changed-before", { theme: "both", settleMs: 2000 });

    // FieldWorks saves: the gloss of the root செல் changes. Only the copy is written.
    const xml = readFileSync(copy, "utf8");
    const sense = xml.indexOf('<rt class="LexSense" guid="01a13b0d-e5dc-d97a-56da-6d8c3b11c28f"');
    assert.ok(sense > 0, "the sense of the root செல் is in the copy");
    const at = xml.indexOf('<AUni ws="en">go</AUni>', sense);
    assert.ok(at > sense && at < sense + 400, "its gloss is go");
    writeFileSync(
      copy,
      `${xml.slice(0, at)}<AUni ws="en">travel</AUni>${xml.slice(at + '<AUni ws="en">go</AUni>'.length)}`,
    );
    const later = new Date(Date.now() + 10_000);
    utimesSync(copy, later, later);

    await api.checkForChanges();
    await until(() => api.grammarChangeStatus() !== undefined, "the status to appear", 30_000);
    const status = api.grammarChangeStatus();
    assert.strictEqual(status?.text, "$(warning) tam: changed in FieldWorks, click to reload");
    assert.match(status?.tooltip ?? "", /builds the grammar again/);
    assert.strictEqual(api.reloadPending, true);
    // Reading is manual only: the old answer is still what Vern gives until the click.
    // Ask for the word again and read that word's analysis: lastAnalysis() alone can hold another word (#334).
    await showAnalysis((g) => g.length > 0, "the analysis of the word, still from the old file");
    assert.ok(
      api.lastAnalysis()?.word === word &&
        glossesOf().includes("go") &&
        !glossesOf().includes("travel"),
      `nothing reloaded by itself: ${api.lastAnalysis()?.word} ${glossesOf()}`,
    );
    await takeScreenshot("grammar-changed-after", { theme: "both", settleMs: 2000 });

    // The click on the status item is this command.
    await vscode.commands.executeCommand("vern.reloadProject");
    await until(() => api.grammarChangeStatus() === undefined, "the status to go", 60_000);
    assert.strictEqual(api.reloadPending, false);

    // Every view answers from the new grammar; none serves the old one.
    await showAnalysis((g) => g.includes("travel"), "the analysis panel to read travel");
    assert.ok(!glossesOf().includes("go"), `the panel still says go: ${glossesOf()}`);
    const hover = await hoverGloss();
    assert.match(hover, /travel/, "the hover says travel after the reload");
    assert.doesNotMatch(hover, /\bgo\b/, "the hover no longer says go");
    const state = await vscode.commands.executeCommand<ReturnType<VernApi["searchState"]>>(
      "vern.searchMorphemes",
      { query: `entry:${m.entries.root}` },
    );
    assert.strictEqual(state?.status, "done", JSON.stringify(state?.error));
    const hit = await tracedHit(api, word, 120_000);
    const glosses = hit.analyses.flatMap((a) => a.morphs.map((x) => x.gloss));
    assert.ok(glosses.includes("travel") && !glosses.includes("go"), `search says ${glosses}`);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await takeScreenshot("grammar-changed-reloaded", { theme: "both", settleMs: 2000 });

    // Back to the sample project for anything that runs after.
    await vscode.commands.executeCommand("vern.pickProject", { path: m.project });
    rmSync(dirname(copyDir), { recursive: true, force: true });
  });
  test("an extra grammar project changed in FieldWorks is named on the status bar and reloaded with the same click (#336)", async () => {
    // Two COPIES of the sample project: one open, one an extra in vern.grammarProjects (never a real project).
    const root = mkdtempSync(join(tmpdir(), "vern-extra-"));
    const openCopy = join(root, "tam", basename(m.project));
    cpSync(dirname(m.project), dirname(openCopy), { recursive: true });
    const extraDir = join(root, "tamb");
    cpSync(dirname(m.project), extraDir, { recursive: true });
    const extra = join(extraDir, "tamb.fwdata");
    renameSync(join(extraDir, basename(m.project)), extra);
    const word = "சென்றான்";
    const glossesOf = () =>
      (api.lastAnalysis()?.analyses ?? []).flatMap((a) => a.morphs.map((x) => x.gloss));
    const analyse = async (project: string | undefined, gloss: string, what: string) => {
      // Ask again until it answers: a request made while a reload settles can be superseded by the panel itself.
      const deadline = Date.now() + 90_000;
      const shown = () => api.lastAnalysis()?.word === word && glossesOf().includes(gloss);
      while (!shown() && Date.now() < deadline) {
        await vscode.commands.executeCommand("vern.showAnalysis", { word, project });
        const next = Math.min(deadline, Date.now() + 10_000);
        while (!shown() && Date.now() < next) await new Promise((r) => setTimeout(r, 100));
      }
      assert.ok(
        shown(),
        `timed out after 90 s waiting for ${what}; glosses ${glossesOf()}; trace ${api.outputTrace().slice(-12).join(" | ")}`,
      );
    };

    await vscode.commands.executeCommand("vern.pickProject", { path: openCopy });
    await setSetting("grammarProjects", [extra]);
    await until(() => api.extraProjects().length === 1, "the extra project to open", 60_000);
    const before = api.extraProjects()[0]?.cachedPath;
    assert.ok(before);
    await analyse(before, "go", "the extra's analysis, with the gloss go");
    assert.strictEqual(api.grammarChangeStatus(), undefined, "nothing says a grammar changed yet");

    // FieldWorks saves the EXTRA project: the gloss of செல் changes. The open project is not touched.
    const xml = readFileSync(extra, "utf8");
    const sense = xml.indexOf('<rt class="LexSense" guid="01a13b0d-e5dc-d97a-56da-6d8c3b11c28f"');
    assert.ok(sense > 0, "the sense of the root செல் is in the copy");
    const at = xml.indexOf('<AUni ws="en">go</AUni>', sense);
    assert.ok(at > sense && at < sense + 400, "its gloss is go");
    writeFileSync(
      extra,
      `${xml.slice(0, at)}<AUni ws="en">travel</AUni>${xml.slice(at + '<AUni ws="en">go</AUni>'.length)}`,
    );
    const later = new Date(Date.now() + 10_000);
    utimesSync(extra, later, later);

    await api.checkForChanges();
    await until(() => api.grammarChangeStatus() !== undefined, "the status to appear", 30_000);
    const status = api.grammarChangeStatus();
    assert.strictEqual(status?.text, "$(warning) tamb: changed in FieldWorks, click to reload");
    assert.doesNotMatch(status?.tooltip ?? "", /\btam changed/, "the open project is not named");
    assert.strictEqual(api.reloadPending, true);
    // Manual only: the extra still answers from the copy it opened.
    await analyse(before, "go", "the extra's analysis, still from the old file");
    assert.ok(!glossesOf().includes("travel"), `nothing reloaded by itself: ${glossesOf()}`);
    await takeScreenshot("grammar-changed-extra", { theme: "both", settleMs: 2000 });

    // The click on the status item is this command: it reloads the extra, and the open project stays correct.
    await vscode.commands.executeCommand("vern.reloadProject");
    await until(() => api.grammarChangeStatus() === undefined, "the status to go", 60_000);
    assert.strictEqual(api.reloadPending, false);
    const after = api.extraProjects()[0]?.cachedPath;
    assert.ok(after && after !== before, "the extra moved to a new copy");
    await analyse(after, "travel", "the extra's analysis to read travel");
    assert.ok(!glossesOf().includes("go"), `the extra still says go: ${glossesOf()}`);
    await analyse(undefined, "go", "the open project to still read go");
    assert.ok(!glossesOf().includes("travel"), `the open project says travel: ${glossesOf()}`);
    await takeScreenshot("grammar-changed-extra-reloaded", { theme: "both", settleMs: 2000 });

    await setSetting("grammarProjects", []);
    await vscode.commands.executeCommand("vern.pickProject", { path: m.project });
    rmSync(root, { recursive: true, force: true });
  });
  test("pictures: the preview's Run checks button and the Problems note that lists the skipped queries (#270, #271)", async () => {
    const dir = join(m.workspace, "guide-pictures");
    mkdirSync(dir, { recursive: true });
    try {
      const corpus = (i: number) =>
        `\`\`\`motif-query\nid: q${i}\nrun: motif query corpus forms --group-by parse.state\n\`\`\``;
      const file = join(dir, "queries.fw.md");
      writeFileSync(
        file,
        [
          "---",
          "fwmd: 1",
          'analysis: "en"',
          'vernacular: "ta"',
          "---",
          "",
          "# GDR-1 Corpus queries",
          "",
          "These queries are Motif's; Vern shows them as written.",
          "",
          ...Array.from({ length: 6 }, (_, i) => `${corpus(i + 1)}\n`),
        ].join("\n"),
      );
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      await vscode.window.showTextDocument(doc);
      await vscode.commands.executeCommand("vern.guide.openPreview");
      await until(() => api.guide.rpcCalls.includes("guide.current"), "the preview", 60_000);
      await takeScreenshot("guide-preview-run-checks", { theme: "both", settleMs: 3000 });
      // Run checks from the preview, as the button does: nothing here runs, and the note lists the six blocks.
      await api.guide.pressRunChecks();
      await vscode.commands.executeCommand("workbench.actions.view.problems");
      await until(
        () =>
          vscode.languages
            .getDiagnostics(doc.uri)
            .some((d) => d.code === "vern.query-unsupported" && d.relatedInformation?.length === 6),
        "the note with six related locations",
        60_000,
      );
      // Expand the note's related information in the Problems list.
      for (const key of ["list.focusFirst", "list.expand"])
        await vscode.commands.executeCommand(key).then(undefined, () => undefined);
      await takeScreenshot("guide-problems-skipped-queries", { theme: "both", settleMs: 2500 });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

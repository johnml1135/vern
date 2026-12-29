import * as assert from "node:assert";
import {
  appendFileSync,
  cpSync,
  existsSync,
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
  classPickerFromIndex,
  extractFiles,
  parseWordListsToml,
  ServeEngine,
  type SourceFile,
  utf8OffsetsToUtf16,
  vernacularFilter,
  wordsOfExtraction,
} from "@vern/engine";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { removeRootsById } from "../../src/words-add-roots.ts";
import { groupDescription } from "../../src/words-controller.ts";
import { scriptFixOf } from "../../src/words-fix.ts";
import { bucketName, bucketText } from "../../src/words-why.ts";
import { ensureTamSample } from "../fixtures/tam-sample.ts";
import { warmMedian } from "../fixtures/warm-median.ts";
import { takeScreenshot } from "../suite/screenshot.ts";
import { tracedHit } from "../suite/search-traced.ts";
import { quietWindow, setSetting } from "../suite/settings.ts";
import { RichWindow, Workbench } from "./cdp.ts";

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
interface Manifest {
  workspace: string;
  project: string;
  corpusFiles: number;
  corpusTokens: number;
  wordList: { file: string; lines: number; distinct: number; misspelling: string };
  story: { file: string; lines: string[]; misspellingLine: number; misspellingColumn: number };
  storyMd: { file: string };
  storyUsfm: { file: string };
  wordListMd: { file: string };
  notTextFiles: string[];
  planted: Planted[];
  unknown: { word: string; tokens: number; files: { file: string; count: number }[] }[];
  wrongScript: { word: string; fix: string; files: { file: string; count: number }[] };
  entries: { root: string; suffix: string };
}
const manifest: Manifest | undefined = manifestPath
  ? JSON.parse(readFileSync(manifestPath, "utf8"))
  : undefined;

// The words the manifest was made for (scripts/integration-fixture.mjs checks them against `pangloss parse`).
const ROOT_FORMS = ["சென்றான்", "செல்வான்", "செல்கிறான்", "சென்றாள்", "செல்வாள்"];
const SUFFIX_FORMS = ["சென்றான்", "செல்வான்", "செல்கிறான்", "வருவான்", "பார்த்தான்", "நடந்தான்", "ஆடினான்"];

/** Seconds a step may take on a CI runner (2 cores); several times what it takes on a developer machine. */
// A CI runner takes: spell up to 15 s, a search 4 to 15 s, the Root finder 4 to 7 s, the Words view about 2 s (the two
// long lists left out of the last three), hover 0.1 s. Each budget is at least four times that, so a loaded runner passes;
// the Root finder's and the Words view's fail at a slowdown of ten and of thirty times (#218).
/** The longest the extension host may be held while a 56,000-line Markdown file is read (#253). */
const HOST_BLOCK_LIMIT_MS = 900;

const BUDGET_S = {
  open: 20,
  hover: 15,
  search: 90,
  rootFinder: 60,
  spell: 60,
  words: 60,
};

/**
 * The two 56,000-line lists hold six of every seven words of the workspace. Searches, the Words view and the Root
 * finder leave them out (vern#621): only the root search reads them, as the one pass over the whole folder. An open
 * document is read all the same, so their own spell check tests see them.
 */
const LISTS = "wordlist";
const excluded = (globs: Record<string, boolean> | undefined) =>
  vscode.workspace
    .getConfiguration("search")
    .update("exclude", globs, vscode.ConfigurationTarget.Global);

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
    await quietWindow();
    // Made long before the Text Policy tests: the watcher can miss a file written in a folder made just before it (#669).
    mkdirSync(join(m.workspace, ".pangloss"), { recursive: true });
    await setSetting("pangloss.path", bin);
    await excluded({ [LISTS]: true });
    await timed("open", "pick the tam sample project", async () => {
      await vscode.commands.executeCommand("vern.pickProject", { path: m.project });
      assert.ok(api.getIndex(), "the sample project index is open");
    });
  });

  suiteTeardown(async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await excluded(undefined);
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
    await takeScreenshot("spell-tamil-problems", { theme: "both", settleMs: 2000 });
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
    await takeScreenshot("spell-tamil-hover", { theme: "both", settleMs: 2000, drawMs: 2000 });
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
    await takeScreenshot("spell-tamil-quickfix", { theme: "both", settleMs: 2000 });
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
    await takeScreenshot("add-word-menu-roots", { theme: "both", settleMs: 2000 });
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    await vscode.commands.executeCommand("hideCodeActionWidget");
    // The Other... form's first step is the class picker: names, then roots, never an id.
    const other = actions.find((a) => a.command?.command === "vern.spell.addStemOther");
    assert.ok(other?.command, "the Other... entry");
    void vscode.commands.executeCommand(
      "vern.spell.addStemOther",
      ...(other.command.arguments ?? []),
    );
    await takeScreenshot("class-picker-roots", { theme: "both", settleMs: 2000 });
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  test("the sample is the real size the personas work at, and the generated workspace is on disk", async () => {
    // Facts about the fixture, so a smaller one cannot make the other tests pass by being easy.
    assert.ok(
      (api.getIndex()?.entryIds().length ?? 0) > 2500,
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
    // Nothing earlier in the run may leave a warning behind: it would show in every later picture's status bar (#391).
    assert.deepStrictEqual(
      vscode.languages
        .getDiagnostics()
        .flatMap(([u, ds]) =>
          ds
            .filter((d) => d.severity === vscode.DiagnosticSeverity.Warning)
            .map((d) => [vscode.workspace.asRelativePath(u), d.source, String(d.code)]),
        ),
      [],
      "no warning left by an earlier test",
    );
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  test("morpheme Search for the root செல் finds its forms in the corpus, at the right places, and says what it covered", async () => {
    // The Words view reads the folder when the side bar first opens, and keeps what it read: it reads now, without the
    // lists, so only this search reads them.
    await vscode.commands.executeCommand("vern.words.focus");
    // Under the 3 minutes after which VS Code drops a closed document: that would restart a stuck read for us (#627).
    await until(() => api.wordsView().status === "done", "the Words view", 150_000);
    await excluded(undefined);
    const state = await timed("search", "root செல் over 3,000 files", async () =>
      vscode.commands.executeCommand<ReturnType<VernApi["searchState"]>>("vern.searchMorphemes", {
        query: `entry:${m.entries.root}`,
      }),
    ).finally(() => excluded({ [LISTS]: true }));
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
    // In the narrow Search sidebar, each hit row keeps its found word unclipped and cuts the analysis first (#586).
    const cdpPort = Number(process.env.VERN_INTEGRATION_CDP_PORT);
    if (cdpPort) {
      let searchWin: RichWindow | undefined;
      for (let i = 0; !searchWin; i++) {
        searchWin = await RichWindow.connect(
          cdpPort,
          '.vern-search .vern-tree-row[aria-level="2"] .vern-tree-description .vern-hit-part',
        ).catch((e: unknown) => {
          if (i >= 50) throw e;
          return undefined;
        });
        if (!searchWin) await sleep(200);
      }
      try {
        const deadline = Date.now() + 10_000;
        let rootRows: Awaited<ReturnType<RichWindow["measure"]>> = [];
        for (;;) {
          const measured = await searchWin.measure(
            '.vern-search .vern-tree-row[aria-level="2"] > .vern-tree-label',
          );
          rootRows = measured.filter(
            (r) => r.hasDescription && ROOT_FORMS.some((w) => r.text.startsWith(w)),
          );
          if (rootRows.length > 0 && rootRows.every((r) => r.title.includes("செல்"))) break;
          assert.ok(
            Date.now() < deadline,
            `timed out waiting for traced root rows in ${JSON.stringify(measured)}`,
          );
          await sleep(150);
        }
        for (const r of rootRows) {
          assert.ok(r.clientWidth > 0, `${r.text} has zero width in row ${r.rowWidth}px`);
          assert.ok(
            r.scrollWidth <= r.clientWidth + 1,
            `${r.text} truncated (${r.scrollWidth}px > ${r.clientWidth}px in ${r.rowWidth}px row)`,
          );
          const word = ROOT_FORMS.find((w) => r.text.startsWith(w));
          assert.ok(word && r.title.includes(word), `tooltip missing ${word}: ${r.title}`);
          assert.ok(
            r.title.includes("செல்"),
            `tooltip missing full analysis for ${r.text}: ${r.title}`,
          );
        }
        const badges = await searchWin.measure(
          '.vern-search .vern-tree-row[aria-level="1"] .vern-badge',
        );
        assert.ok(badges.length > 0, "expected file group count badges");
        for (const b of badges) {
          assert.ok(
            b.right <= b.rowRight + 1,
            `file group badge "${b.text}" clipped (${b.right}px > row right ${b.rowRight}px)`,
          );
        }
        console.log(
          `[integration] Search hit row word widths: ${rootRows
            .map((r) => `${r.text}=${r.clientWidth}/${r.scrollWidth}px (row ${r.rowWidth}px)`)
            .join(", ")}`,
        );
      } finally {
        searchWin.close();
      }
    }
    // The layout the later tests start from: the Search view shown alone, then the other views back.
    const others = ["vern.words", "vern.rootFinder"];
    for (const id of others) await vscode.commands.executeCommand(`${id}.removeView`);
    await vscode.commands.executeCommand("vern.searchView.focus");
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
    const others = ["vern.words", "vern.rootFinder"];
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

  test("a cancelled morpheme search keeps what it found, names an item that matched nothing, and shows no Maybe", async () => {
    const cdpPort = Number(process.env.VERN_INTEGRATION_CDP_PORT);
    if (!cdpPort) return;
    // The other views step aside so the picture shows the answers in the side bar's whole height.
    const others = ["vern.words", "vern.rootFinder", "vern.buildWord"];
    // A view can only be removed once its container has been drawn.
    await vscode.commands.executeCommand("workbench.view.extension.vern");
    await sleep(500);
    for (const id of others) await vscode.commands.executeCommand(`${id}.removeView`);
    await vscode.commands.executeCommand("vern.searchView.focus");
    // Each chunk of words waits a second, so there is a search to cancel.
    api.slowSearchParses(1000);
    const running = vscode.commands.executeCommand<ReturnType<VernApi["searchState"]>>(
      "vern.searchMorphemes",
      { query: `entry:${m.entries.suffix} | nonesuch` },
    );
    let page: RichWindow | undefined;
    let shown = 0;
    try {
      await until(
        () =>
          api.searchState().status === "running" &&
          (api.searchState().outcome?.counts.confirmed ?? 0) > 0,
        `confirmed words while the search runs (${JSON.stringify(api.searchState().progress)})`,
        120_000,
      );
      shown = api.searchState().outcome?.counts.confirmed ?? 0;
      page = await RichWindow.connect(cdpPort, ".vern-search");
      await page.click(await page.find("editor", ".vern-search button", "Cancel"));
      const state = await running;
      assert.strictEqual(state?.status, "done", JSON.stringify(state?.error));
      const o = state.outcome;
      assert.ok(o?.coverage.stopped, "the outcome says it was stopped");
      assert.ok(
        o.counts.confirmed >= shown,
        `${o.counts.confirmed} confirmed, ${shown} were shown`,
      );
      assert.ok(o.coverage.words.searched > 0, "it says how many words it searched");
      assert.deepStrictEqual(
        o.resolved.filter((r) => r.absent).map((r) => r.token),
        ["nonesuch"],
      );
      await sleep(1000);
      const text = (await page.labels("editor", ".vern-search")).join(" ").replace(/\s+/g, " ");
      assert.match(text, /stopped/i, text.slice(0, 500));
      assert.match(text, /nonesuch” matched nothing in the grammar/i, text.slice(0, 500));
      assert.doesNotMatch(text, /maybe/i);
      await takeScreenshot("search-cancelled", { theme: "both", settleMs: 1500 });
    } finally {
      api.slowSearchParses(0);
      page?.close();
      for (const id of others) await vscode.commands.executeCommand(`${id}.focus`);
    }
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
    await takeScreenshot("root-finder-classes", { theme: "both", settleMs: 2000 });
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
        await takeScreenshot("spell-markdown", { theme: "both", settleMs: 2000 });
      else await takeScreenshot("spell-usfm", { theme: "both", settleMs: 2000 });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    }
  });

  test("English prose in a .ts file and a .json file is not spell checked: no findings, not a vernacular document (#224)", async () => {
    for (const rel of m.notTextFiles) {
      const doc = await vscode.workspace.openTextDocument(file(rel));
      await vscode.window.showTextDocument(doc);
      await sleep(1500);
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

  test("spell check of a .fw.md file with lang= spans: only the Tamil spans are checked, unmarked text and other languages are left alone (#316)", async () => {
    const dir = join(m.workspace, "fwmd-lang");
    mkdirSync(dir, { recursive: true });
    const mixed = join(dir, "mixed.fw.md");
    const [first, second, third] = m.story.lines as [string, string, string];
    writeFileSync(
      mixed,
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
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(mixed));
    await vscode.window.showTextDocument(doc);
    await until(() => api.spellStatusText().includes("Spell: on"), "Spell: on", 120_000);
    const words = api.spellFindings(doc.uri).map((f) => f.word);
    assert.deepStrictEqual(words, [m.wordList.misspelling], "only the Tamil typo is marked");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    rmSync(dir, { recursive: true, force: true });
  });

  test("a nested span, a footnote and a language div in a quote are each checked in their own language (#563)", async () => {
    const dir = join(m.workspace, "fwmd-reading");
    mkdirSync(dir, { recursive: true });
    const note = join(dir, "reading.fw.md");
    const typo = m.wordList.misspelling;
    const [first] = m.story.lines as [string, ...string[]];
    const text = [
      "---",
      "fwmd: 1",
      "vernacular: ta",
      "analysis: en",
      "---",
      "",
      "# Three places a word can be",
      "",
      `[[an English aside]{lang=en} ${typo}]{lang=ta} after a span inside a span.`,
      "",
      `A sentence with a footnote.[^1]`,
      "",
      `[^1]: The footnote quotes [${typo}]{.v}.`,
      "",
      "> A quote in English, with a passage in Tamil:",
      ">",
      "> ::: {lang=ta}",
      `> ${first.replace(".", "")} ${typo}`,
      "> :::",
      "",
    ].join("\n");
    writeFileSync(note, text);
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(note));
    await vscode.window.showTextDocument(doc);
    const places = [...text.matchAll(new RegExp(typo, "g"))].map((hit) => hit.index);
    assert.strictEqual(places.length, 3);
    await until(
      () => api.spellFindings(doc.uri).length >= places.length,
      "the three findings",
      120_000,
    );
    const found = [...api.spellFindings(doc.uri)].sort((a, b) => a.start - b.start);
    assert.deepStrictEqual(
      found.map((f) => [f.word, f.start]),
      places.map((start) => [typo, start]),
      "the Tamil typo in each place, and no English word",
    );
    await takeScreenshot("fwmd-reading", { theme: "both", settleMs: 2000 });

    // A first letter saved as a code beside bold (#685): the quick fix is offered and keeps the code the bold needs.
    const known = first.split(" ")[0] as string;
    const code = `&#${typo.codePointAt(0)};`;
    const coded = `[**${known}.**${code}${typo.slice(1)}]{lang=ta}`;
    const saved = join(dir, "coded.fw.md");
    writeFileSync(saved, `---\nfwmd: 1\n---\n\n${coded}\n`);
    const codedDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(saved));
    await vscode.window.showTextDocument(codedDoc);
    const onCoded = () => api.spellFindings(codedDoc.uri).find((f) => f.word === typo);
    await until(() => onCoded() !== undefined, "the finding on the coded word", 120_000);
    const finding = onCoded();
    assert.ok(finding);
    assert.strictEqual(codedDoc.getText().slice(finding.start, finding.start + code.length), code);
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    const at = codedDoc.positionAt(finding.start + code.length);
    editor.selection = new vscode.Selection(at, at);
    await vscode.commands.executeCommand("editor.action.quickFix");
    await takeScreenshot("fwmd-coded-quickfix", { theme: "light", settleMs: 2000 });
    await vscode.commands.executeCommand("hideCodeActionWidget");
    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
      "vscode.executeCodeActionProvider",
      codedDoc.uri,
      new vscode.Range(codedDoc.positionAt(finding.start), codedDoc.positionAt(finding.end)),
      vscode.CodeActionKind.QuickFix.value,
    );
    const change = actions.find((a) => a.edit && a.title.startsWith("Change to"));
    assert.ok(change?.edit, `a suggestion for the coded word: ${actions.map((a) => a.title)}`);
    await vscode.workspace.applyEdit(change.edit);
    const line = codedDoc.lineAt(4).text;
    assert.ok(line.startsWith(`[**${known}.**&#`), `the bold keeps its code: ${line}`);
    assert.match(line, /\]\{lang=ta\}$/);
    await until(
      () => api.spellFindings(codedDoc.uri).length === 0,
      "the changed word to read as the suggestion",
      60_000,
    );
    await vscode.commands.executeCommand("workbench.action.files.revert");

    // Bold that ends inside the word (#686): the fix changes the letters after it and leaves the markers.
    // The fixture's SUGGEST_WORD, செல்வா; PanGloss suggests செல்வம் for it among others.
    const cut = "\u0b9a\u0bc6\u0bb2\u0bcd\u0bb5\u0bbe";
    const [head, tail] = [cut.slice(0, 4), cut.slice(4)];
    const half = join(dir, "partly-bold.fw.md");
    writeFileSync(half, `---\nfwmd: 1\n---\n\n[**${head}**${tail}]{lang=ta}\n`);
    const halfDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(half));
    const halfEditor = await vscode.window.showTextDocument(halfDoc);
    const onHalf = () => api.spellFindings(halfDoc.uri).find((f) => f.word === cut);
    await until(() => onHalf() !== undefined, "the finding on the partly bold word", 120_000);
    const bold = onHalf();
    assert.ok(bold);
    halfEditor.selection = new vscode.Selection(
      halfDoc.positionAt(bold.start),
      halfDoc.positionAt(bold.start),
    );
    await vscode.commands.executeCommand("editor.action.quickFix");
    await takeScreenshot("fwmd-partly-bold-quickfix", { theme: "light", settleMs: 2000 });
    await vscode.commands.executeCommand("hideCodeActionWidget");
    const offered = await vscode.commands.executeCommand<vscode.CodeAction[]>(
      "vscode.executeCodeActionProvider",
      halfDoc.uri,
      new vscode.Range(halfDoc.positionAt(bold.start), halfDoc.positionAt(bold.end)),
      vscode.CodeActionKind.QuickFix.value,
    );
    const wanted = `${head}\u0bb5\u0bae\u0bcd`;
    const longer = offered.find((a) => a.edit && a.title.includes(wanted));
    assert.ok(
      longer?.edit,
      `a suggestion for the partly bold word: ${offered.map((a) => a.title)}`,
    );
    // When PanGloss also suggests words that cannot be written over the bold split, a disabled note says so (#693).
    const disabled = offered.filter((a) => a.disabled);
    for (const note of disabled) {
      assert.strictEqual(
        note.title,
        "Other suggestions are not offered here (change this word by hand)",
        `unexpected disabled action beside offered fix: ${note.title}`,
      );
    }
    await vscode.workspace.applyEdit(longer.edit);
    const fixed = halfDoc.lineAt(4).text;
    assert.strictEqual(
      fixed,
      `[**${head}**\u0bb5\u0bae\u0bcd]{lang=ta}`,
      "the bold covers the same letters",
    );
    await until(
      () => api.spellFindings(halfDoc.uri).length === 0,
      "the partly bold word to read as the suggestion",
      60_000,
    );
    await vscode.commands.executeCommand("workbench.action.files.revert");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    rmSync(dir, { recursive: true, force: true });
  });

  test("suggest refused: PanGloss answers bad_request, the lightbulb is empty and one warning says why (#301)", async function () {
    if (process.platform === "win32") return this.skip(); // the stand-in PanGloss is a node script with a shebang
    const refusalText = "PanGloss refused the suggest request";
    const proxy = resolve(__dirname, "../../test/fixtures/refusing-suggest-pangloss.mjs");
    process.env.VERN_REAL_PANGLOSS = bin;
    // Clear notifications before switching to the proxy so we never delete its once-per-session refusal toast if VS
    // Code's own lightbulb triggers `suggest` as soon as the file opens (#634).
    await vscode.commands.executeCommand("notifications.clearAll");
    await setSetting("pangloss.path", proxy);
    const cdpPort = Number(process.env.VERN_INTEGRATION_CDP_PORT ?? 0);
    let workbench: Workbench | undefined;
    let showedList = false;
    try {
      const doc = await vscode.workspace.openTextDocument(file(m.story.file));
      const editor = await vscode.window.showTextDocument(doc);
      const at = new vscode.Position(m.story.misspellingLine, m.story.misspellingColumn + 1);
      // Wait for the stand-in PanGloss to reach ready (so its onReady refresh cannot cancel our suggest request),
      // and for VS Code to hold the diagnostic at `at` (provideCodeActions only reads ctx.diagnostics).
      await until(
        () =>
          api.loadedProjects().some((p) => p.state.kind === "ready") &&
          api.spellFindings(doc.uri).some((f) => f.word === m.wordList.misspelling) &&
          vscode.languages
            .getDiagnostics(doc.uri)
            .some((d) => d.source === "Vern spell" && d.range.contains(at)) &&
          vscode.window.activeTextEditor?.document.uri.toString() === doc.uri.toString(),
        "the stand-in PanGloss to be ready and the misspelling diagnostic published",
        120_000,
      );
      editor.selection = new vscode.Selection(at, at);
      await until(
        () => vscode.window.activeTextEditor?.selection.active.isEqual(at) === true,
        "the cursor to move into the misspelling",
        10_000,
      );
      const diag = vscode.languages
        .getDiagnostics(doc.uri)
        .find((d) => d.source === "Vern spell" && d.range.contains(at));
      assert.ok(diag, "the misspelling diagnostic at the cursor");
      // Trigger code actions through executeCodeActionProvider so ctx.diagnostics comes straight from VS Code's
      // diagnostic collection instead of racing renderer focus/selection updates in editor.action.quickFix (#634).
      let actions: vscode.CodeAction[] =
        (await vscode.commands.executeCommand<vscode.CodeAction[]>(
          "vscode.executeCodeActionProvider",
          doc.uri,
          diag.range,
          vscode.CodeActionKind.QuickFix.value,
        )) ?? [];
      const seenActionTitles = new Set(actions.map((a) => a.title));
      if (cdpPort > 0) workbench = await Workbench.connect(cdpPort);
      const deadline = Date.now() + 30_000;
      let warnings: string[] = [];
      let retried = false;
      for (;;) {
        const logSeen = api.outputTrace().some((l) => l.includes(refusalText));
        warnings = workbench ? await workbench.texts(".notification-list-item-message") : [];
        if (workbench && logSeen && !showedList && !warnings.some((w) => w.includes(refusalText))) {
          // A toast that auto-hid, collapsed, or was not shown in the toast container still lives in the list.
          await vscode.commands.executeCommand("notifications.showList");
          showedList = true;
          await sleep(200);
          warnings = await workbench.texts(".notification-list-item-message");
        }
        const warningSeen: boolean | "unavailable" = workbench
          ? warnings.some((w) => w.includes(refusalText))
          : "unavailable";
        if (logSeen && warningSeen !== false) break;
        // If a refresh or cancellation aborted the first code action request before logging, re-ask once.
        if (!logSeen && !retried) {
          retried = true;
          const firstTitles = actions.map((a) => a.title);
          console.log(
            `[integration] refusal not logged after first executeCodeActionProvider (#634); actions=${JSON.stringify(firstTitles)}, retrying once`,
          );
          actions =
            (await vscode.commands.executeCommand<vscode.CodeAction[]>(
              "vscode.executeCodeActionProvider",
              doc.uri,
              diag.range,
              vscode.CodeActionKind.QuickFix.value,
            )) ?? [];
          for (const a of actions) seenActionTitles.add(a.title);
          continue;
        }
        if (Date.now() >= deadline) {
          const missing =
            !logSeen && warningSeen === false
              ? "both log line and warning"
              : !logSeen
                ? "log line"
                : "warning";
          const toastText: string[] = workbench
            ? await workbench
                .texts(
                  ".notifications-toasts, .notifications-center, .notification-toast-container",
                )
                .catch((e: unknown) => [`toastText failed: ${String(e)}`])
            : [];
          const held: Record<string, unknown> = {
            missing,
            logSeen,
            warningSeen,
            showedList,
            warnings,
            toastText,
            actions: [...seenActionTitles],
            spell: api.spellStatusText(),
            engines: api.loadedProjects().map((p) => p.state.kind),
            diagnosticsAtCursor: vscode.languages
              .getDiagnostics(doc.uri)
              .filter((d) => d.range.contains(at))
              .map((d) => d.message),
            activeEditor: vscode.window.activeTextEditor?.document.uri.fsPath,
            trace: api.outputTrace().slice(-15),
          };
          assert.fail(
            `timed out after 30 s waiting for the refusal to be logged and shown (missing ${missing}); ${JSON.stringify(held)}`,
          );
        }
        await sleep(100);
      }
      const allTitles = [...seenActionTitles];
      assert.ok(
        !allTitles.some((t) => t.startsWith("Change to")),
        `no suggestions when suggest is refused: ${JSON.stringify(allTitles)}`,
      );
      if (workbench) {
        const refusalWarnings = warnings.filter((w) => w.includes(refusalText));
        assert.strictEqual(
          refusalWarnings.length,
          1,
          `expected one refusal warning, saw ${JSON.stringify(refusalWarnings)}`,
        );
      }
      await vscode.commands.executeCommand("editor.action.quickFix");
      await takeScreenshot("suggest-refused", {
        theme: "light",
        settleMs: 3000,
        keepNotifications: true,
      });
    } finally {
      if (showedList) await vscode.commands.executeCommand("notifications.hideList");
      workbench?.close();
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
          const r = rel === "" ? e.name : `${rel}/${e.name}`;
          if (e.name.startsWith(".") || r === LISTS) continue;
          if (e.isDirectory()) await walk(r);
          else
            sources.push({
              path: r,
              text: new TextDecoder("utf-8").decode(readFileSync(join(m.workspace, r))),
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
    // The view must finish by itself: the Refresh below would hide one that is stuck (#627).
    await until(() => api.wordsView().status === "done", "the Words view by itself", 60_000);
    await timed("words", "the Words view reads and checks the folder", async () => {
      // The view has read the folder before (the root search): Refresh makes this a read of every file again.
      await vscode.commands.executeCommand("vern.words.refresh");
      await until(() => api.wordsView().status === "done", "the Words view", 300_000);
    });
    const unknownOf = () =>
      api
        .wordsView()
        .languages.flatMap((l) =>
          l.groups.filter((g) => g.key === "unknown").map((g) => ({ l, g })),
        )
        .find(({ g }) => g.words.some((w) => w.word === m.unknown[0]?.word));
    // The files were written outside VS Code: a view that was already showing follows them a quiet second later (#470).
    await until(
      () =>
        api.wordsScans().settled && api.wordsView().status === "done" && unknownOf() !== undefined,
      "the view to settle with the planted unknown words in an Unknown group",
      300_000,
    );
    const found = unknownOf();
    assert.ok(found, "the planted unknown words are in an Unknown group");
    const project = found.l.project;
    assert.ok(project, "the unknown words belong to the tam project");

    // PanGloss `classify` answers `other-script` for a word wholly in a script the grammar's inventory lacks (#524), so the
    // fixture's English words show, counted, in the Other language group: the fixture's English words are in it, each with the tokens and files of a direct read.
    const otherLanguage = found.l.groups.find((g) => g.key === "other-language");
    const english = [...direct.keys()].filter((w) => /^[A-Za-z]+$/.test(w));
    assert.ok(english.length > 0, "the corpus has English words");
    for (const w of english) {
      const row = otherLanguage?.words.find((r) => r.word === w);
      assert.ok(row, `${w} is in the Other language group`);
      assert.ok(row.count > 0 && row.files > 0, `${w} has its counts`);
    }

    // Each row carries PanGloss's own bucket, and the tree says why in plain words (#525): an English word is in another
    // script than the grammar's letters, and the line names the letter.
    const firstEnglish = english[0] as string;
    const englishRow = otherLanguage?.words.find((r) => r.word === firstEnglish);
    assert.strictEqual(englishRow?.verdict.bucket, "other-script", "PanGloss's bucket is kept");
    const englishWhy = api.wordWhy(project, firstEnglish);
    assert.strictEqual(englishWhy[0], "Reason: another script");
    assert.ok(
      englishWhy.some((l) => /^Letters? .+ (is|are) in the Latin script$/.test(l)),
      `the evidence names the foreign letters once, by script: ${englishWhy.join(" | ")}`,
    );
    assert.strictEqual(
      englishWhy.filter((l) => /script$/.test(l) && !l.startsWith("Reason")).length,
      1,
      "one line per script, not per letter",
    );
    const plantedRow = found.g.words.find((w) => w.word === m.unknown[0]?.word);
    assert.ok(plantedRow, "the planted unknown word has a row");
    const unknownWhy = api.wordWhy(project, plantedRow.word);
    assert.strictEqual(
      unknownWhy[0],
      `Reason: ${bucketText(plantedRow.verdict)}`,
      "the first line says PanGloss's bucket in words",
    );
    assert.ok(
      ["unknown", "likely-typo", "out-of-inventory"].includes(plantedRow.verdict.bucket),
      `an unknown-group row is one of the rejected buckets: ${plantedRow.verdict.bucket}`,
    );
    assert.ok(!unknownWhy[0]?.includes("PanGloss says"), "no jargon in the first line");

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
            console.log(
              `[integration] open documents: ${vscode.workspace.textDocuments
                .filter((d) => d.uri.scheme === "file" && /guide-/.test(d.fileName))
                .map((d) => `${d.fileName} closed=${d.isClosed} dirty=${d.isDirty}`)
                .join("; ")}`,
            );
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

    // Open the first planted word so the picture shows its files and lines.
    await vscode.commands.executeCommand("vern.words.reveal", {
      project,
      word: m.unknown[0]?.word,
    });
    await takeScreenshot("folder-unknown-words", { theme: "both", settleMs: 2500 });
    // A word in another bucket opened shows why PanGloss put it there (#525), above its files.
    // The Words tree gets the side bar to itself: the other views are collapsed and the bottom panel is closed.
    await vscode.commands.executeCommand("workbench.action.closePanel");
    const stepAside = ["vern.rootFinder", "vern.buildWord"];
    for (const id of stepAside) await vscode.commands.executeCommand(`${id}.removeView`);
    try {
      await vscode.commands.executeCommand("vern.words.reveal", { project, word: english[0] });
      await takeScreenshot("words-buckets", { theme: "both", settleMs: 2500 });

      // Copy puts the word, PanGloss's bucket and rule ids and the evidence on the clipboard (#539).
      const englishNode = {
        kind: "word",
        project,
        group: "other-language",
        row: englishRow,
      };
      await vscode.env.clipboard.writeText("");
      await vscode.commands.executeCommand("vern.words.copy", englishNode);
      const copied = (await vscode.env.clipboard.readText()).split("\n");
      assert.strictEqual(copied[0], `Word: ${firstEnglish}`);
      assert.match(
        copied[1] ?? "",
        new RegExp(`^Found: ${englishRow?.count} times? in ${englishRow?.files} files?$`),
      );
      assert.ok(copied.includes("Reason: another script"), `reason copied: ${copied.join(" | ")}`);
      assert.ok(copied.includes("Bucket: other-script"), "PanGloss's bucket id is copied");
      for (const line of englishWhy.slice(1))
        assert.ok(copied.includes(line), `evidence line copied: ${line}`);
      // A reason line of the tree copies the same text.
      await vscode.env.clipboard.writeText("");
      await vscode.commands.executeCommand("vern.words.copy", {
        kind: "why",
        project,
        word: firstEnglish,
        line: englishWhy[0],
      });
      assert.strictEqual(
        (await vscode.env.clipboard.readText()).split("\n")[0],
        `Word: ${firstEnglish}`,
      );

      // Counts per bucket sit under each group and match the rows (#540); the filter shows one bucket only.
      const rowsOf = () =>
        api.wordsView().languages.flatMap((l) => l.groups.flatMap((g) => g.words));
      const allRows = rowsOf();
      const scriptWords = allRows.filter((r) => r.verdict.bucket === "other-script");
      assert.ok(scriptWords.length > 0 && scriptWords.length < allRows.length, "several buckets");
      const group = api
        .wordsView()
        .languages.find((l) => l.project === project)
        ?.groups.find((g) => g.key === "other-language");
      assert.strictEqual(
        group?.buckets.find((b) => b.label === "another script")?.words,
        group?.words.filter((r) => r.verdict.bucket === "other-script").length,
        "the group's count for a bucket is its rows in that bucket",
      );
      assert.ok(
        group && groupDescription(group).includes("Another script"),
        `group row description includes reason count (#557): ${group ? groupDescription(group) : "missing"}`,
      );
      // Copy Shown Words works without a reason filter too (#557).
      await vscode.env.clipboard.writeText("");
      await vscode.commands.executeCommand("vern.words.copyReason", { includePlaces: false });
      const unfilteredCopy = (await vscode.env.clipboard.readText()).split("\n");
      assert.strictEqual(unfilteredCopy[0], "word\treason\tbucket\trule id\ttokens");
      assert.strictEqual(
        unfilteredCopy.length - 1,
        allRows.length,
        "unfiltered copy includes every shown word",
      );
      const countedTotal = api
        .wordsView()
        .languages.flatMap((l) => l.groups.flatMap((g) => g.buckets))
        .reduce((a, b) => a + b.words, 0);
      assert.strictEqual(countedTotal, allRows.length, "every row is counted in one bucket");
      // The picker lists each bucket with its count.
      const picking = vscode.commands.executeCommand("vern.words.bucket");
      await takeScreenshot("words-bucket-picker", { theme: "both", settleMs: 1500 });
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      await picking;
      await vscode.commands.executeCommand("vern.words.bucket", { bucket: "another script" });
      await until(
        () => api.wordsView().bucket === "another script",
        "the bucket filter to apply",
        10_000,
      );
      const filtered = rowsOf();
      assert.strictEqual(
        filtered.length,
        scriptWords.length,
        "only the chosen bucket's words show",
      );
      assert.ok(
        filtered.every((r) => r.verdict.bucket === "other-script"),
        "every shown word is in that bucket",
      );
      assert.ok(
        api.wordsMessage()?.includes("another script"),
        `the message line names the bucket: ${api.wordsMessage()}`,
      );
      await vscode.commands.executeCommand("vern.words.reveal", { project, word: firstEnglish });
      await takeScreenshot("words-bucket-filter", { theme: "both", settleMs: 2500 });
      assert.ok(
        api.wordsView().languages.every((l) => l.groups.every((g) => g.words.length > 0)),
        "groups the reason filter leaves empty are not listed",
      );
      // Copy Shown Words puts a TSV header and exactly the shown words on the clipboard (#545, #556, #557).
      await vscode.env.clipboard.writeText("");
      await vscode.commands.executeCommand("vern.words.copyReason", { includePlaces: false });
      const copiedList = (await vscode.env.clipboard.readText()).split("\n");
      assert.strictEqual(
        copiedList[0],
        "word\treason\tbucket\trule id\ttokens",
        "the copied TSV starts with column headers",
      );
      const copiedRows = copiedList.slice(1);
      assert.deepStrictEqual(
        copiedRows.map((l) => l.split("\t")[0]),
        filtered.map((r) => r.word),
        "the clipboard holds the shown words, in the order shown",
      );
      for (const [i, line] of copiedRows.entries()) {
        const [word, reason, bucket, , tokens] = line.split("\t");
        const row = filtered[i];
        assert.strictEqual(reason, "Another script", `reason of ${word}`);
        assert.strictEqual(bucket, "other-script", `bucket id of ${word}`);
        assert.strictEqual(tokens, String(row?.count), `tokens of ${word}`);
      }
      await vscode.commands.executeCommand("vern.words.copyReason", { includePlaces: true });
      const copiedWithPlaces = (await vscode.env.clipboard.readText()).split("\n");
      assert.strictEqual(
        copiedWithPlaces[0],
        "word\treason\tbucket\trule id\ttokens\tplaces",
        "the copied TSV with places includes the places header",
      );
      assert.strictEqual(copiedWithPlaces.length, copiedList.length);
      const firstPlaces = copiedWithPlaces[1]?.split("\t")[5] ?? "";
      assert.ok(
        firstPlaces.length > 0 &&
          firstPlaces.split("; ").every((p) => /^.+:\d+$/.test(p) || !p.includes(":")),
        `places column should contain file:line entries: ${firstPlaces}`,
      );
      assert.ok(
        /:\d+/.test(firstPlaces),
        `at least one place should include a 1-based line number: ${firstPlaces}`,
      );
      // Clear the reason filter before checking wrong-script (#560): "look-alike letters" is not in "another script".
      await vscode.commands.executeCommand("vern.words.clearFilter");
      assert.strictEqual(api.wordsView().bucket, undefined, "clear removes the reason filter");
      await until(
        () => api.wordsView().bucket === undefined && rowsOf().length === allRows.length,
        "every bucket to show again before checking wrong-script",
        10_000,
      );
      // One action to fix a wrong-script word (vern#538, #560), only from PanGloss's real `evidence.fix`.
      const fixable = allRows.find((r) => scriptFixOf(r.verdict) !== undefined);
      const noFix = allRows.filter((r) => scriptFixOf(r.verdict) === undefined);
      for (const r of noFix.slice(0, 50))
        assert.ok(
          !api.wordFlags(project, r.word)?.includes("vern.scriptFix"),
          `${r.word}: no fix, no action`,
        );
      assert.ok(
        fixable,
        "the generated workspace has a word with a real PanGloss evidence.fix (#560)",
      );
      assert.strictEqual(
        fixable.word,
        m.wrongScript.word,
        "the planted wrong-script word is offered",
      );
      assert.strictEqual(
        scriptFixOf(fixable.verdict),
        m.wrongScript.fix,
        "PanGloss gives the expected fixed word",
      );
      assert.ok(
        api.wordFlags(project, fixable.word)?.includes("vern.scriptFix"),
        "a row with a fix carries the action",
      );
      const fixPlaces = api.wordPlaces(project, fixable.word);
      assert.strictEqual(
        fixPlaces.length,
        m.wrongScript.files.reduce((a, f) => a + f.count, 0),
        "the fixable word has all planted places",
      );
      const before = new Map(
        m.wrongScript.files.map(
          (f) =>
            [
              resolve(m.workspace, f.file),
              readFileSync(resolve(m.workspace, f.file), "utf8"),
            ] as const,
        ),
      );
      const applying = vscode.commands.executeCommand<
        { changed: number; files: number } | undefined
      >("vern.words.fixScript", { kind: "word", project, group: "undecided", row: fixable });
      await takeScreenshot("words-fix-script-preview-sample", { theme: "both", settleMs: 1500 });
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      const outcome = await applying;
      assert.ok(
        outcome && outcome.changed === fixPlaces.length,
        "the fix changed all planted places",
      );
      assert.strictEqual(outcome.files, m.wrongScript.files.length, "across both planted files");
      const replacement = scriptFixOf(fixable.verdict) as string;
      // The edit is left unsaved: the open documents hold the new text, the disk the old.
      for (const [p, text] of before) {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(p));
        assert.strictEqual(
          doc.getText(),
          text.split(fixable.word).join(replacement),
          `${basename(p)}: exactly the word's occurrences changed`,
        );
        assert.strictEqual(readFileSync(p, "utf8"), text, `${basename(p)}: not saved by the fix`);
      }
      await vscode.commands.executeCommand("workbench.action.files.saveAll");
      await vscode.commands.executeCommand("vern.words.refresh");
      const expectedRows = allRows.filter((r) => r.word !== fixable.word);
      await until(
        () => api.wordsView().status === "done" && !rowsOf().some((r) => r.word === fixable.word),
        "the fixed word to leave the Words view",
        120_000,
      );
      await until(
        () => rowsOf().length === expectedRows.length,
        "every bucket to show again",
        10_000,
      );

      // The word report carries the reason of each word and per-reason totals that match the view (#544).
      // Snapshot from the refreshed view so செல்வான்'s +2 tokens after fixing செல்𑌵ான் are included (#560).
      const afterRows = rowsOf();
      const viewTotals = new Map<string, { words: number; tokens: number }>();
      for (const r of afterRows) {
        const label = bucketName(bucketText(r.verdict));
        const t = viewTotals.get(label) ?? { words: 0, tokens: 0 };
        t.words += 1;
        t.tokens += r.count;
        viewTotals.set(label, t);
      }
      const reportMd = await vscode.commands.executeCommand<string>("vern.wordReport", {
        scope: { kind: "workspace" },
        morpheme: "",
      });
      const reasonSection = reportMd?.split("## Reasons")[1]?.split("\n## ")[0] ?? "";
      const reported = new Map<string, { words: number; tokens: number }>();
      for (const line of reasonSection.split("\n")) {
        const cells = line.split("|").map((c) => c.trim());
        if (cells.length >= 4 && /^\d+$/.test(cells[2] ?? ""))
          reported.set(cells[1] ?? "", { words: Number(cells[2]), tokens: Number(cells[3]) });
      }
      assert.deepStrictEqual(
        reported,
        viewTotals,
        "the report's words and tokens per reason match the view",
      );
      assert.ok(reported.size > 1, "several reasons in the report");
      const tsvPath = join(tmpdir(), `vern-counts-${process.pid}.tsv`);
      await vscode.commands.executeCommand("vern.wordReport.saveCounts", {
        target: vscode.Uri.file(tsvPath),
      });
      const tsvRows = readFileSync(tsvPath, "utf8")
        .replace(/^\uFEFF/, "")
        .trimEnd()
        .split("\n")
        .map((l) => l.split("\t"));
      rmSync(tsvPath, { force: true });
      assert.deepStrictEqual(tsvRows[0], [
        "language",
        "word",
        "status",
        "tokens",
        "files",
        "reason",
        "bucket",
        "rule id",
      ]);
      const bucketOfWord = new Map(afterRows.map((r) => [r.word, r.verdict.bucket]));
      const tsvWords = tsvRows.slice(1).filter((r) => bucketOfWord.has(r[1] ?? ""));
      assert.strictEqual(
        tsvWords.length,
        afterRows.length,
        "the TSV has a row for every word of the view",
      );
      for (const r of tsvWords) {
        assert.strictEqual(r[6], bucketOfWord.get(r[1] ?? ""), `bucket id of ${r[1]}`);
        assert.ok((r[5] ?? "") !== "", `reason of ${r[1]}`);
      }
    } finally {
      await vscode.commands.executeCommand("vern.words.clearFilter");
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("vscode.moveViews", {
        viewIds: stepAside,
        destinationId: "workbench.view.extension.vern",
      });
    }

    // Quick fixes from the group: Ignore word and This word is fine take a word out of Unknown.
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
  test("a file under .pangloss leaves the Words view's words, counts and files as they were (vern#565)", async function () {
    this.timeout(600_000);
    // A language no project has, so no engine reads it: only the scan could.
    const file = join(m.workspace, ".pangloss", "roots.zz.json");
    const read = async () => {
      await vscode.commands.executeCommand("vern.words.refresh");
      await until(
        () => api.wordsScans().settled && api.wordsView().status === "done",
        "the Words view",
        300_000,
      );
      const v = api.wordsView();
      return {
        files: v.coverage?.files,
        words: v.languages
          .flatMap((l) => l.groups.flatMap((g) => g.words.map((w) => `${w.word} ${w.count}`)))
          .sort(),
      };
    };
    const before = await read();
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ entries: [{ stem: "ரொட்டா", gloss: "vernown" }] }));
      assert.deepStrictEqual(await read(), before);
    } finally {
      rmSync(file, { force: true });
    }
  });

  test("the Words view follows files added, changed, renamed and deleted outside VS Code, with one rescan for a burst (#470)", async function () {
    // A folder that is made, moved or deleted is one read of everything, and a loaded runner takes a while over each.
    this.timeout(1_800_000);
    await vscode.commands.executeCommand("vern.words.focus");
    await until(() => api.wordsView().status === "done", "the Words view", 300_000);
    const dir = join(m.workspace, "watch-470");
    rmSync(dir, { recursive: true, force: true });
    // The folders are made first and left empty: a made folder is one read of everything, the files put in them are
    // single events.
    // They sit beside `dir` at the workspace root: VS Code's watcher reports no events for files in a folder nested
    // in a folder made after it started (the CI diagnosis of #470), only for the workspace's own children.
    const subDir = join(m.workspace, "watch-470-sub");
    const bulk = join(m.workspace, "watch-470-bulk");
    for (const d of [subDir, bulk]) rmSync(d, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    mkdirSync(subDir, { recursive: true });
    mkdirSync(bulk, { recursive: true });
    await until(
      () => api.wordsScans().settled && api.wordsView().status === "done",
      "the Words view to settle",
      300_000,
    );
    // The marker words are plain Latin words no grammar knows: they land in a group of the view with their counts.
    const rowOf = (word: string) => {
      for (const l of api.wordsView().languages)
        for (const g of l.groups) {
          const row = g.words.find((w) => w.word === word);
          if (row) return { count: row.count, files: row.files };
        }
      return undefined;
    };
    // The folder read directly: every word of every file under `dir`, counted per word.
    const direct = (): Map<string, { count: number; files: number }> => {
      const out = new Map<string, { count: number; files: number }>();
      const walk = (d: string) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
          const p = join(d, e.name);
          if (e.isDirectory()) walk(p);
          else {
            const per = new Map<string, number>();
            for (const w of readFileSync(p, "utf8").match(/[a-z]+/g) ?? [])
              per.set(w, (per.get(w) ?? 0) + 1);
            for (const [w, n] of per) {
              const cur = out.get(w) ?? { count: 0, files: 0 };
              out.set(w, { count: cur.count + n, files: cur.files + 1 });
            }
          }
        }
      };
      for (const d of [dir, subDir, bulk]) if (existsSync(d)) walk(d);
      return out;
    };
    const agrees = () => {
      for (const [w, want] of direct()) {
        const got = rowOf(w);
        if (got?.count !== want.count || got.files !== want.files) return false;
      }
      return true;
    };
    const gone = (...words: string[]) => words.every((w) => rowOf(w) === undefined);

    // Added, changed and deleted through node:fs: the view agrees with a direct read of the folder.
    writeFileSync(join(dir, "a.md"), "wvalpha wvalpha\n");
    writeFileSync(join(dir, "b.md"), "wvbravo\n");
    writeFileSync(join(dir, "c.md"), "wvcharlie wvalpha\n");
    await until(
      () => rowOf("wvalpha")?.count === 3 && agrees(),
      "the added files to show",
      300_000,
    );
    writeFileSync(join(dir, "b.md"), "wvbravo wvbravo wvdelta\n");
    unlinkSync(join(dir, "c.md"));
    await until(
      () => agrees() && gone("wvcharlie") && rowOf("wvbravo")?.count === 2,
      "the changed and deleted files to show",
      300_000,
    );
    assert.strictEqual(rowOf("wvalpha")?.count, 2, "a deleted file's words are no longer counted");

    // Renamed outside VS Code: the words stay, under the new name.
    const placesOfWord = (word: string) =>
      api
        .wordsView()
        .languages.flatMap((l) => api.wordPlaces(l.project, word))
        .map((p) => p.path);
    assert.ok(
      placesOfWord("wvalpha").some((p) => p.endsWith("a.md")),
      "before the rename the word is in a.md",
    );
    renameSync(join(dir, "a.md"), join(dir, "a2.md"));
    await until(
      () => placesOfWord("wvalpha").some((p) => p.endsWith("a2.md")) && agrees(),
      "the renamed file",
      300_000,
    );
    assert.ok(
      !placesOfWord("wvalpha").some((p) => p.endsWith("/a.md") || p === "a.md"),
      "the old name is gone",
    );
    assert.strictEqual(rowOf("wvalpha")?.count, 2);

    // A deleted folder takes its files' words with it.
    writeFileSync(join(subDir, "d.md"), "wvecho wvecho\n");
    await until(() => rowOf("wvecho")?.count === 2, "the folder's file to show", 300_000);
    rmSync(subDir, { recursive: true });
    await until(
      () => gone("wvecho") && agrees() && api.wordsScans().settled,
      "the deleted folder's words to go",
      300_000,
    );

    // Events in excluded folders and of other file types are ignored (exact scan-count guard is in words-watch.test.ts).
    const beforeIgnored = api.wordsScans();
    mkdirSync(join(m.workspace, "node_modules", "wv470"), { recursive: true });
    const excluded = join(m.workspace, "node_modules", "wv470", "x.md");
    writeFileSync(excluded, "wvexcluded\n");
    writeFileSync(join(dir, "picture.png"), "wvpicture\n");
    rmSync(join(m.workspace, "node_modules", "wv470"), { recursive: true, force: true });
    // The picture is not text Vern reads, so a direct read of the folder must not count it either.
    rmSync(join(dir, "picture.png"));

    // A file open with unsaved edits keeps counting its editor text when another file changes on disk.
    const open = await vscode.workspace.openTextDocument(vscode.Uri.file(join(dir, "b.md")));
    await vscode.window.showTextDocument(open, { preview: false });
    const edit = new vscode.WorkspaceEdit();
    edit.insert(open.uri, new vscode.Position(0, 0), "wvunsaved ");
    await vscode.workspace.applyEdit(edit);
    assert.ok(open.isDirty, "the edit is unsaved");
    // The same file changes on disk: it is read again and the editor's text, not the disk copy, is what counts.
    writeFileSync(join(dir, "b.md"), "wvbravo wvbravo wvdelta wvbravo\n");
    writeFileSync(join(dir, "e.md"), "wvfoxtrot\n");
    await until(
      () => rowOf("wvfoxtrot")?.count === 1 && api.wordsScans().settled,
      "the new file to show",
      300_000,
    );
    assert.ok(gone("wvexcluded", "wvpicture"), "excluded paths are not counted");
    const afterIgnored = api.wordsScans();
    assert.strictEqual(
      afterIgnored.full,
      beforeIgnored.full,
      "excluded paths and non-text deletes triggered no whole scan",
    );
    assert.strictEqual(
      afterIgnored.patched,
      beforeIgnored.patched + 1,
      "only the b.md/e.md edit triggered a patch",
    );
    assert.strictEqual(rowOf("wvunsaved")?.count, 1, "the editor's unsaved text is still counted");
    assert.strictEqual(rowOf("wvbravo")?.count, 2, "the editor's text, not the new disk copy");
    // Closed without saving: the disk copy counts again.
    await vscode.commands.executeCommand("workbench.action.files.revert");
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    await until(
      () => gone("wvunsaved") && rowOf("wvbravo")?.count === 3 && agrees(),
      "the closed document to count as its file",
      300_000,
    );

    // A change that arrives during a read is not lost.
    const reads = api.wordsScans();
    writeFileSync(join(dir, "f.md"), "wvgolf\n");
    await until(
      () => {
        const n = api.wordsScans();
        return n.full + n.patched > reads.full + reads.patched;
      },
      "the read of the first change to begin",
      30_000,
    );
    writeFileSync(join(dir, "g.md"), "wvhotel\n");
    await until(
      () => rowOf("wvgolf") !== undefined && rowOf("wvhotel") !== undefined && agrees(),
      "both changes to show",
      300_000,
    );

    // 3,000 files added at once, as by a checkout: one rescan, and the view agrees with the folder.
    const before = api.wordsScans();
    const t0 = Date.now();
    for (let i = 0; i < 3000; i++) writeFileSync(join(bulk, `f${i}.md`), "wvbulk\n");
    const wrote = Date.now() - t0;
    await until(() => rowOf("wvbulk")?.files === 3000, "3,000 added files to show", 300_000);
    await until(() => api.wordsScans().settled, "the view to finish reading", 300_000);
    const after = api.wordsScans();
    console.log(
      `[integration] 3,000 files written in ${wrote} ms: ${after.full - before.full} whole and ${after.patched - before.patched} patched reads`,
    );
    // The OS watcher may deliver the tail of a burst after the first read began, so a few files can follow as one
    // small patch: the claim is one whole read for the burst, never one per file.
    assert.strictEqual(after.full - before.full, 1, "3,000 added files caused one whole read");
    assert.ok(after.patched - before.patched <= 1, "the tail of the burst is at most one patch");
    // And changed at once.
    const before2 = api.wordsScans();
    for (let i = 0; i < 3000; i++) writeFileSync(join(bulk, `f${i}.md`), "wvbulk wvbulk\n");
    await until(() => rowOf("wvbulk")?.count === 6000, "3,000 changed files to show", 300_000);
    await until(() => api.wordsScans().settled, "the view to finish reading", 300_000);
    const after2 = api.wordsScans();
    assert.strictEqual(after2.full - before2.full, 1, "3,000 changed files caused one whole read");
    assert.ok(after2.patched - before2.patched <= 1, "the tail of the burst is at most one patch");
    rmSync(bulk, { recursive: true });
    await until(() => gone("wvbulk") && agrees(), "3,000 deleted files to go", 300_000);

    // The Root finder is open and has counted: it follows the folder too, but not while it is hidden.
    await vscode.commands.executeCommand("vern.rootFinder.focus");
    await until(
      () =>
        api.rootFinder.state().matching !== undefined &&
        api.rootFinder.state().status === "idle" &&
        api.wordsScans().settled,
      "the Root finder to count",
      300_000,
    );
    // Hidden, the view reads nothing; shown again, it reads once and agrees.
    await vscode.commands.executeCommand("workbench.view.explorer");
    await until(() => !api.wordsScans().staleHidden, "the view to be settled", 5000);
    writeFileSync(join(dir, "h.md"), "wvindia\n");
    await until(() => api.wordsScans().staleHidden, "the hidden view to be marked stale", 30_000);
    const hidden = api.wordsScans();
    await sleep(1500);
    assert.strictEqual(rowOf("wvindia"), undefined, "a hidden view is not read");
    assert.deepStrictEqual(
      [api.wordsScans().full, api.wordsScans().patched],
      [hidden.full, hidden.patched],
    );
    await vscode.commands.executeCommand("vern.words.focus");
    await until(
      () => rowOf("wvindia")?.count === 1 && agrees(),
      "the shown view to read again",
      300_000,
    );
    assert.ok(!api.wordsScans().staleHidden);
    rmSync(dir, { recursive: true, force: true });
    rmSync(bulk, { recursive: true, force: true });
    await until(() => gone("wvalpha", "wvindia"), "the folder's words to go", 300_000);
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
    await takeScreenshot("grammar-changed-before.light", { theme: "light", settleMs: 2000 });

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
    await takeScreenshot("grammar-changed-reloaded.light", { theme: "light", settleMs: 2000 });

    // Build a Word keeps no root of the project it was chosen in (#639).
    const rootRows = await api.searchMorphemes({ query: "செல்", kind: "root" });
    assert.strictEqual(rootRows.kind, "ok", JSON.stringify(rootRows));
    const chosen = rootRows.outcome.rows.find((r) => r.entryGuid && r.msaGuid);
    assert.ok(chosen?.entryGuid && chosen.msaGuid);
    await api.buildWordSetRoot({
      key: "switch",
      entryGuid: chosen.entryGuid,
      msaGuid: chosen.msaGuid,
      msaClass: "MoStemMsa",
      form: chosen.form,
      category: chosen.category,
    });
    assert.ok(api.buildWordState().root, "a root is chosen");

    // Picking the project already open, here after its reload, changes nothing in either view (#644).
    await vscode.commands.executeCommand("vern.pickProject", { path: copy });
    assert.ok(api.buildWordState().root, "the same project's pick dropped the root");
    assert.ok(api.searchState().outcome, "the same project's pick dropped the results");

    // Back to the sample project for anything that runs after.
    await vscode.commands.executeCommand("vern.pickProject", { path: m.project });
    assert.strictEqual(api.buildWordState().root, undefined, "the root stayed after the switch");
    // Search keeps no result, and no entry of the query, of the project it was run in (#644).
    const searched = api.searchState();
    assert.strictEqual(searched.status, "idle", "the search stayed after the switch");
    assert.strictEqual(searched.outcome, undefined);
    assert.strictEqual(searched.query, "");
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
    await takeScreenshot("grammar-changed-extra.light", { theme: "light", settleMs: 2000 });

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
    await takeScreenshot("grammar-changed-extra-reloaded.light", {
      theme: "light",
      settleMs: 2000,
    });

    // A second project whose file has the open one's name (#635, #636), declaring a second language so that a
    // selection lists words of both: each is told apart by its own folder, never by the copy Vern reads.
    const oldDir = join(root, "tam-old");
    cpSync(dirname(m.project), oldDir, { recursive: true });
    const old = join(oldDir, basename(m.project));
    writeFileSync(
      old,
      readFileSync(old, "utf8").replace(
        /(<(?:Cur)?VernWss>\s*<Uni>ta)(<\/Uni>)/g,
        "$1 qaa-x-two$2",
      ),
    );
    await setSetting("grammarProjects", [old]);
    await until(
      () => api.extraProjects()[0]?.source === old,
      "the project of the same name to open",
      60_000,
    );
    const notes = join(m.workspace, "same-name");
    mkdirSync(notes, { recursive: true });
    const note = join(notes, "note.fw.md");
    writeFileSync(note, `---\nfwmd: 1\n---\n\n[அவன் ${word}]{lang=ta} [செல்வான்]{lang=qaa-x-two}\n`);
    const editor = await vscode.window.showTextDocument(vscode.Uri.file(note));
    const line = editor.document.lineCount - 1;
    editor.selection = new vscode.Selection(
      editor.document.lineAt(line - 1).range.start,
      editor.document.lineAt(line - 1).range.end,
    );
    await vscode.commands.executeCommand("vern.showAnalysis");
    await until(
      () => {
        const sel = api.lastSelection();
        return (
          sel !== undefined &&
          sel.done === sel.total &&
          new Set(sel.items.map((x) => x.project)).size === 2
        );
      },
      "the list of both projects' words",
      90_000,
    );
    const both =
      /Vern: .*tam \(tam\) ready.*tam \(tam-old\) ready|tam \(tam-old\) ready.*tam \(tam\) ready/;
    await until(() => both.test(api.statusText()), "both told apart on the status bar", 60_000);
    assert.match(api.statusTooltip(), /tam \(tam\): loaded/);
    assert.match(api.statusTooltip(), /tam \(tam-old\): loaded/);
    await takeScreenshot("same-name-projects", { theme: "both", settleMs: 2500 });
    // The Words view names the projects the same way (#677).
    await vscode.commands.executeCommand("vern.words.refresh");
    const words = api.wordsView();
    assert.deepEqual(
      words.languages
        .map((l) => l.label)
        .filter((l) => l.startsWith("tam"))
        .sort(),
      ["tam (tam)", "tam (tam-old)"],
      `the Words view after a refresh: status ${words.status}, error ${words.error ?? "none"}`,
    );

    // Picking the other one as the main project: the first keeps its serve, and is still told apart by its own folder.
    await setSetting("grammarProjects", []);
    await vscode.commands.executeCommand("vern.pickProject", { path: old });
    await analyse(undefined, "go", "the picked project of the same name");
    await until(() => both.test(api.statusText()), "the project picked before", 60_000);

    await vscode.commands.executeCommand("vern.pickProject", { path: m.project });
    rmSync(notes, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });
  test("a second FieldWorks project is added with a command, checks its language, and is removed again (#607)", async () => {
    // Two COPIES of the sample project: one chosen, one declaring a second language (never a real project).
    const root = mkdtempSync(join(tmpdir(), "vern-add-"));
    const openCopy = join(root, "tam", basename(m.project));
    cpSync(dirname(m.project), dirname(openCopy), { recursive: true });
    const secondDir = join(root, "second");
    cpSync(dirname(m.project), secondDir, { recursive: true });
    const second = join(secondDir, "second.fwdata");
    renameSync(join(secondDir, basename(m.project)), second);
    writeFileSync(
      second,
      readFileSync(second, "utf8").replace(
        /(<(?:Cur)?VernWss>\s*<Uni>ta)(<\/Uni>)/g,
        "$1 qaa-x-two$2",
      ),
    );
    const dir = join(m.workspace, "second-language");
    mkdirSync(dir, { recursive: true });
    const note = join(dir, "note.fw.md");
    const [line] = m.story.lines as [string];
    writeFileSync(
      note,
      `---\nfwmd: 1\n---\n\n[${line.replace(".", "")} ${m.wordList.misspelling}]{lang=qaa-x-two}\n`,
    );
    // Text of the main project's language, for Search: it reads nothing of the note's, which has no grammar yet.
    writeFileSync(join(dir, "plain.txt"), `${ROOT_FORMS.join(" ")}\n`);
    const search = () =>
      vscode.commands.executeCommand<ReturnType<VernApi["searchState"]>>("vern.searchMorphemes", {
        query: `entry:${m.entries.root}`,
      });
    const workspaceSettings = join(m.workspace, ".vscode");
    const hadSettings = existsSync(workspaceSettings);
    const listed = () =>
      vscode.workspace.getConfiguration("vern").inspect<string[]>("grammarProjects")
        ?.workspaceValue;
    const noGrammar = () => api.spellStatusText().includes("no grammar for");

    // The list shows the folder of the copies, so no picture can show a project of this machine.
    await setSetting("projectsFolder", root);
    // The Words view reads the note alone here: the whole workspace takes it longer than this test may.
    const others = readdirSync(m.workspace).filter((name) => name !== "second-language");
    await excluded(Object.fromEntries(others.map((name) => [name, true])));
    try {
      /** The words the Words view lists under a language, or under "No grammar" (no project). */
      const listedWords = (grammar: boolean) =>
        api
          .wordsView()
          .languages.filter((l) => (l.project !== undefined) === grammar)
          .flatMap((l) => l.groups.flatMap((g) => g.words.map((w) => w.word)));
      const wordsBecome = (grammar: boolean, what: string) =>
        until(() => listedWords(grammar).includes(m.wordList.misspelling), what, 30_000);
      await vscode.commands.executeCommand("vern.pickProject", { path: openCopy });
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(note));
      await vscode.window.showTextDocument(doc);
      await until(noGrammar, "no grammar for the second language", 60_000);
      await vscode.commands.executeCommand("vern.words.focus");
      await vscode.commands.executeCommand("vern.words.refresh");
      await wordsBecome(false, "the second language under No grammar");
      await takeScreenshot("add-project-no-grammar", { theme: "both", settleMs: 500 });

      const adding = vscode.commands.executeCommand("vern.addProject");
      await sleep(1500);
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      await adding;
      assert.strictEqual(listed(), undefined, "a closed list writes nothing");

      // The list a person clicks: its last row is Add (#611), and the first row of the list it opens is the second project.
      const picking = vscode.commands.executeCommand("vern.pickProject");
      await sleep(1500);
      await vscode.commands.executeCommand("workbench.action.quickOpenSelectPrevious");
      await takeScreenshot("add-project-pick-row", { theme: "both", settleMs: 800 });
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      await picking;
      await takeScreenshot("add-project-list", { theme: "both", settleMs: 1500 });
      await sleep(500);
      await vscode.commands.executeCommand("notifications.clearAll");
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      await until(() => listed() !== undefined, "the project to be written", 10_000);
      assert.deepStrictEqual(listed(), [second]);
      const added = () => api.outputTrace().find((l) => l.includes("Vern: added second"));
      await until(() => added() !== undefined, "the added message", 60_000);
      assert.match(
        added() ?? "",
        /added second, for Tamil and qaa-x-two\..*Your main project, tam, already checks Tamil/,
      );
      await takeScreenshot("add-project-message", {
        theme: "both",
        keepNotifications: true,
        settleMs: 800,
      });
      await vscode.commands.executeCommand("notifications.clearAll");
      await vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup");
      await until(
        () => api.spellFindings(doc.uri).length === 1,
        "the second language to be checked",
        60_000,
      );
      assert.deepStrictEqual(
        api.spellFindings(doc.uri).map((f) => f.word),
        [m.wordList.misspelling],
      );
      assert.strictEqual(api.extraProjects().length, 1);
      await wordsBecome(true, "the Words view to check the second language (#613)");
      assert.deepStrictEqual(listedWords(false), [], "no word is left under No grammar");
      await takeScreenshot("add-project-checked", { theme: "both", settleMs: 500 });
      // Another private-use language is not the added one, so its text has no grammar (#646).
      const other = join(dir, "other.fw.md");
      writeFileSync(other, readFileSync(note, "utf8").replace("qaa-x-two", "qaa-x-other"));
      const elsewhere = await vscode.workspace.openTextDocument(vscode.Uri.file(other));
      await vscode.window.showTextDocument(elsewhere);
      await until(noGrammar, "no grammar for another private-use language", 60_000);
      assert.deepStrictEqual(api.spellFindings(elsewhere.uri), []);
      await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
      rmSync(other);
      await vscode.commands.executeCommand("vern.addProject", { path: second });
      assert.deepStrictEqual(listed(), [second], "never written twice");

      // One that cannot be opened is not kept.
      const written: number[] = [];
      const writes = vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("vern.grammarProjects")) written.push(listed()?.length ?? 0);
      });
      try {
        await vscode.commands.executeCommand("vern.addProject", {
          path: join(root, "gone.fwdata"),
        });
        // Written, then taken out again: two entries first, so a command that wrote nothing fails here.
        await until(
          () => written.includes(2) && listed()?.length === 1,
          "the unopenable entry to be taken out",
          30_000,
        );
      } finally {
        writes.dispose();
      }
      assert.deepStrictEqual(listed(), [second]);
      await vscode.commands.executeCommand("notifications.clearAll");

      const removing = vscode.commands.executeCommand("vern.removeProject");
      await takeScreenshot("remove-project-list", { theme: "both", settleMs: 500 });
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      await removing;
      await vscode.commands.executeCommand("vern.removeProject", { path: second });
      assert.strictEqual(listed(), undefined);
      await until(noGrammar, "the second language to have no grammar again", 60_000);
      await until(() => api.spellFindings(doc.uri).length === 0, "its marks to go", 30_000);
      await wordsBecome(false, "the words back under No grammar");

      // Search, with results in hand, says an added project is not in them and drops them when it goes (#650).
      await vscode.commands.executeCommand("vern.searchView.focus");
      const searched = await search();
      assert.strictEqual(searched?.status, "done", JSON.stringify(searched?.error));
      const hits = () => api.searchState().outcome?.hits.length ?? 0;
      assert.ok(hits() > 0, "the search has hits");
      const found = hits();
      // `searchState` works the line out when read; the page asking again shows it was told.
      const asked = () => api.rpcCalls.filter((c) => c === "search.current").length;
      const before = asked();
      await vscode.commands.executeCommand("vern.addProject", { path: second });
      await until(
        () => asked() > before && api.searchState().notSearched?.[0] === "second",
        "Search to say the added project is not in its results",
        60_000,
      );
      assert.strictEqual(hits(), found, "the results stay");
      await vscode.commands.executeCommand("notifications.clearAll");
      // The Search view sits in the panel by now: made tall, the line and its button are both in the picture.
      await vscode.commands.executeCommand("workbench.action.toggleMaximizedPanel");
      await takeScreenshot("search-added-project", { theme: "both", settleMs: 1500 });
      await vscode.commands.executeCommand("workbench.action.toggleMaximizedPanel");
      await search();
      assert.strictEqual(api.searchState().notSearched, undefined, "searching again includes it");
      await vscode.commands.executeCommand("vern.removeProject", { path: second });
      await until(
        () => api.searchState().removed?.[0] === "second",
        "Search to report the removed project (#650, #651)",
        60_000,
      );
      // With per-project totals (#651), tam's hits stay and only the removed project's hits are gone.
      assert.strictEqual(api.searchState().status, "done");
      assert.ok((api.searchState().outcome?.hits.length ?? 0) > 0, "tam's hits remain");
      assert.ok(
        api.searchState().outcome?.hits.every((h) => h.project !== second),
        "no hits from the removed project remain",
      );

      // The Root finder, open while the project is added again, offers it and reads its words (#614).
      await vscode.commands.executeCommand("vern.rootFinder.focus");
      const offered = () => api.rootFinder.state().projects.length;
      await until(() => offered() === 1, "the Root finder to offer one project", 60_000);
      await vscode.commands.executeCommand("vern.addProject", { path: second });
      await until(() => offered() === 2, "the Root finder to offer the added project", 60_000);
      const first = api.rootFinder.state().project ?? "";
      await api.rootFinder.setFilter({ pattern: "" }, api.extraProjects()[0]?.cachedPath);
      assert.ok(
        (api.rootFinder.state().matching ?? 0) > 0,
        `the added project's unknown words are read: ${JSON.stringify(api.rootFinder.state())}`,
      );
      // An Accept from rows the view showed before the language changed writes nothing (#654).
      const late = await api.rootFinder.accept(first, [{ key: "kitab" }]);
      assert.strictEqual(late.ok ? "written" : late.error.code, "project_changed");
      assert.ok(
        api.rootFinder.state().notes.some((n) => n.startsWith("Nothing was written")),
        `the view says so: ${JSON.stringify(api.rootFinder.state().notes)}`,
      );
      await vscode.commands.executeCommand("vern.removeProject", { path: second });
      await until(() => offered() === 1, "the Root finder to stop offering it", 60_000);
    } finally {
      await excluded({ [LISTS]: true });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.workspace
        .getConfiguration("vern")
        .update("grammarProjects", undefined, vscode.ConfigurationTarget.Workspace);
      await setSetting("projectsFolder", undefined);
      await vscode.commands.executeCommand("vern.pickProject", { path: m.project });
      if (!hadSettings) rmSync(workspaceSettings, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });
  test("the fix command on a wrong-script row shows the places, then changes exactly them, unsaved (#538, recorded classify reply)", async () => {
    // PanGloss's reply for a word with a Cyrillic look-alike letter, recorded from the serve protocol's classify example. The
    // tam sample has no such word, so the planted files are scanned for real (the places come from the scan) and the row's
    // verdict is the recorded one: the flag, the command, the preview and the edit are all the shipped path.
    const word = "t\u0430y";
    const recorded = {
      class: "undecided" as const,
      bucket: "wrong-script" as const,
      ruleId: "script.wrong-script",
      evidence: {
        fix: {
          word: "tay",
          changes: [{ at: 1, from: "\u0430", to: "a", fromScript: "Cyrl", toScript: "Latn" }],
        },
      },
    };
    assert.strictEqual(scriptFixOf(recorded), "tay");
    const one = join(m.workspace, "wrong-script-fix-one.txt");
    const two = join(m.workspace, "wrong-script-fix-two.txt");
    const textOne = `${word} kati ${word}\nkato ${word}\n`;
    writeFileSync(one, textOne);
    writeFileSync(two, `kato ${word}\n`);
    await vscode.commands.executeCommand("vern.words.focus");
    await vscode.commands.executeCommand("vern.words.refresh");
    const rowOf = () =>
      api
        .wordsView()
        .languages.flatMap((l) =>
          l.groups.flatMap((g) =>
            g.words
              .filter((r) => r.word === word)
              .map((row) => ({ project: l.project, group: g.key, row })),
          ),
        )[0];
    await until(
      () => api.wordsView().status === "done" && rowOf() !== undefined,
      "the planted word to be in the Words view",
      300_000,
    );
    const at = rowOf();
    assert.ok(at);
    assert.strictEqual(at.row.count, 4, "the scan counts the four tokens");
    const node = {
      kind: "word",
      project: at.project,
      group: at.group,
      row: { ...at.row, verdict: recorded },
    };
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(one));
    await vscode.window.showTextDocument(doc);
    // The picture is of the preview only: the busy panel and side bar are closed before it opens (closing one later
    // would take the focus and dismiss the picker).
    await vscode.commands.executeCommand("workbench.action.closePanel");
    await vscode.commands.executeCommand("workbench.action.closeSidebar");
    const applying = vscode.commands.executeCommand<
      { changed: number; files: number; skipped: number; cancelled: boolean } | undefined
    >("vern.words.fixScript", node);
    await takeScreenshot("words-fix-script-preview", { theme: "both", settleMs: 1500 });
    await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
    const outcome = await applying;
    assert.deepStrictEqual(outcome, { changed: 4, files: 2, skipped: 0, cancelled: false });
    assert.strictEqual(readFileSync(one, "utf8"), textOne, "nothing is saved by the fix");
    const docOne = await vscode.workspace.openTextDocument(vscode.Uri.file(one));
    const docTwo = await vscode.workspace.openTextDocument(vscode.Uri.file(two));
    assert.ok(docOne.isDirty && docTwo.isDirty, "both files are left unsaved");
    assert.strictEqual(docOne.getText(), "tay kati tay\nkato tay\n");
    assert.strictEqual(docTwo.getText(), "kato tay\n");
    await takeScreenshot("words-fix-script-done", { theme: "both", settleMs: 2000 });
    // Saving is the person's: the Words view then reads the files again and the word moves.
    await docOne.save();
    await docTwo.save();
    assert.strictEqual(readFileSync(two, "utf8"), "kato tay\n");
    await vscode.commands.executeCommand("vern.words.focus");
    await until(() => rowOf() === undefined, "the fixed word to leave the Words view", 120_000);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    const gone = new vscode.WorkspaceEdit();
    gone.deleteFile(vscode.Uri.file(one));
    gone.deleteFile(vscode.Uri.file(two));
    await vscode.workspace.applyEdit(gone);
  });

  test("letters outside the alphabet are named by PanGloss and outlined inside the word, with UTF-16 ranges (#198)", async () => {
    // A Tamil word with a Latin x after it, one with an astral letter (U+10780, a Latin letter of two UTF-16 units), and English
    // wholly in another script, which stays unflagged (the prescreen of #353 stays until PanGloss can say "another language").
    const text = `${ROOT_FORMS[0]} ${ROOT_FORMS[1]}x hello ${ROOT_FORMS[2]}\u{10780} ${ROOT_FORMS[3]}\n`;
    const path = join(m.workspace, "wrong-script-letters.txt");
    writeFileSync(path, text);
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path));
    const editor = await vscode.window.showTextDocument(doc);
    await until(
      () =>
        api.spellFindings(doc.uri).length >= 2 &&
        api.spellStatusText().startsWith("$(check) Spell:"),
      "the two findings",
      120_000,
    );
    const found = api.spellFindings(doc.uri);
    assert.deepStrictEqual(
      found.map((f) => f.word),
      [`${ROOT_FORMS[1]}x`, `${ROOT_FORMS[2]}\u{10780}`],
      "only the two words with a foreign letter are marked; hello is another language",
    );
    for (const f of found) {
      assert.strictEqual(f.category, "invalidShape");
      assert.strictEqual(f.marks?.length, 1, `${f.word}: one letter named by PanGloss`);
      const mark = f.marks?.[0];
      assert.ok(mark);
      // The range in the document is exactly the letter, whatever its width in UTF-16 units.
      assert.strictEqual(
        doc.getText(new vscode.Range(doc.positionAt(mark.start), doc.positionAt(mark.end))),
        mark.letter,
      );
      assert.strictEqual(mark.script, "Latn");
      assert.strictEqual(mark.end, f.end, "the foreign letter ends each of these words");
    }
    assert.strictEqual(
      (found[1]?.marks?.[0]?.end ?? 0) - (found[1]?.marks?.[0]?.start ?? 0),
      2,
      "the astral letter is two UTF-16 units",
    );
    const at = doc.positionAt(found[0]?.start ?? 0);
    editor.selection = new vscode.Selection(at, at);
    const messages = vscode.languages.getDiagnostics(doc.uri).map((d) => d.message);
    assert.ok(
      messages.some((t) => /has a letter Tamil does not use: x \(Latin\)/.test(t)),
      `the Problems text names the letter: ${messages.join(" | ")}`,
    );
    await vscode.commands.executeCommand("workbench.actions.view.problems");
    await takeScreenshot("wrong-script-letters", { theme: "both", settleMs: 2000 });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    // Deleted through VS Code on purpose: the Words view hears only of deletes made through VS Code, not of a file removed by git or a terminal (a separate, older defect, filed by the lead); it counts the folder's files and must not keep this one.
    const gone = new vscode.WorkspaceEdit();
    gone.deleteFile(doc.uri);
    await vscode.workspace.applyEdit(gone);
  });

  test("a slow word: the quick-fix menu opens with the first answer and Still looking..., then shows the full list (#447)", async () => {
    // A word of the grammar with three letters added: PanGloss finds one correction at once and keeps searching past its
    // first-answer time (checked on v0.43.2 with the tam sample).
    const slow = "மாவீரன்ககக";
    const slowFile = file("stories/slow-word.txt");
    writeFileSync(slowFile.fsPath, `${slow}\n`, "utf8");
    // The new file makes the Words view and the Root finder read again: the pictures wait for both to finish. Before
    // the word is opened: from then on its search runs, and a wait would see it end before the first answer is read.
    await vscode.commands.executeCommand("vern.words.focus");
    await until(
      () =>
        api.wordsView().languages.some((l) => api.wordPlaces(l.project, slow).length > 0) &&
        api.wordsScans().settled &&
        !["scanning", "running"].includes(api.rootFinder.state().status),
      "the Words view and the Root finder to finish reading the slow word",
      180_000,
    );
    const doc = await vscode.workspace.openTextDocument(slowFile);
    const editor = await vscode.window.showTextDocument(doc);
    await until(() => api.spellStatusText() === "$(check) Spell: on", "Spell: on", 120_000);
    await until(() => api.spellFindings(doc.uri).length > 0, "the slow word to be marked", 60_000);
    const at = new vscode.Position(0, 2);
    editor.selection = new vscode.Selection(at, at);
    const range = doc.getWordRangeAtPosition(at) ?? new vscode.Range(at, at);
    const actionsOf = () =>
      vscode.commands.executeCommand<vscode.CodeAction[]>(
        "vscode.executeCodeActionProvider",
        doc.uri,
        range,
        vscode.CodeActionKind.QuickFix.value,
      );
    const first = await actionsOf();
    const looking = first.filter((a) => a.title.startsWith("Still looking..."));
    assert.strictEqual(looking.length, 1, "one Still looking entry while PanGloss is searching");
    assert.ok(
      first.some((a) => a.title.startsWith("Change to")),
      `the first answer holds a correction: ${first.map((a) => a.title).join(" | ")}`,
    );
    await vscode.commands.executeCommand("editor.action.quickFix");
    await takeScreenshot("staged-suggest-looking", { theme: "both", settleMs: 2000 });
    await vscode.commands.executeCommand("hideCodeActionWidget");
    const entry = looking[0];
    assert.ok(entry?.command, "the entry has a command");
    // Choosing it waits for PanGloss's final answer and opens the menu again, now without the entry.
    await vscode.commands.executeCommand(entry.command.command, ...(entry.command.arguments ?? []));
    await takeScreenshot("staged-suggest-full", { theme: "both", settleMs: 2000 });
    const after = await actionsOf();
    assert.strictEqual(
      after.filter((a) => a.title.startsWith("Still looking...")).length,
      0,
      "no Still looking entry once the final answer is in",
    );
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    unlinkSync(slowFile.fsPath);
  });

  test("the Words view reads a folder with folders inside it that appears outside VS Code in one step (#470)", async function () {
    this.timeout(900_000);
    await vscode.commands.executeCommand("vern.words.focus");
    await until(
      () => api.wordsScans().settled && api.wordsView().status === "done",
      "the Words view to settle",
      300_000,
    );
    const copied = join(m.workspace, "watch-470-copied");
    const made = join(m.workspace, "watch-470-made");
    const scratch = mkdtempSync(join(tmpdir(), "vern-watch-470-"));
    for (const d of [copied, made]) rmSync(d, { recursive: true, force: true });
    const rowOf = (word: string) =>
      api
        .wordsView()
        .languages.flatMap((l) => l.groups.flatMap((g) => g.words))
        .find((w) => w.word === word);
    try {
      // A folder with folders inside it, copied in at once.
      mkdirSync(join(scratch, "tree", "one", "two"), { recursive: true });
      writeFileSync(join(scratch, "tree", "top.md"), "wvcopiedtop\n");
      writeFileSync(join(scratch, "tree", "one", "mid.md"), "wvcopiedmid wvcopiedmid\n");
      writeFileSync(join(scratch, "tree", "one", "two", "deep.md"), "wvcopieddeep\n");
      cpSync(join(scratch, "tree"), copied, { recursive: true });
      // And one made in one step: folders inside folders, with a file at the bottom.
      mkdirSync(join(made, "x", "y"), { recursive: true });
      writeFileSync(join(made, "x", "y", "f.md"), "wvmadedeep\n");
      await until(
        () =>
          rowOf("wvcopiedtop") !== undefined &&
          rowOf("wvcopiedmid")?.count === 2 &&
          rowOf("wvcopieddeep") !== undefined &&
          rowOf("wvmadedeep") !== undefined,
        "the words of the folders made in one step to show",
        300_000,
      );
    } finally {
      for (const d of [copied, made]) rmSync(d, { recursive: true, force: true });
      rmSync(scratch, { recursive: true, force: true });
    }
    await until(
      () => api.wordsScans().settled && rowOf("wvcopiedtop") === undefined,
      "the words of the removed folders to go",
      300_000,
    );
  });

  test("Find a Morpheme: lexiconSearch handles misspelled Tamil, gloss, feature, slot filter, <50ms latency, and renders the picker dropdown (#293)", async () => {
    // 1-edit misspelling ('நடந்து' -> 'நடத்து'); on v0.52.0 'நடந்த்' returns 0 matches / didYouMean: null.
    const misspelled = await api.searchMorphemes({ query: "நடந்து" });
    assert.strictEqual(misspelled.kind, "ok", JSON.stringify(misspelled));
    assert.ok(misspelled.outcome.didYouMean, "misspelled Tamil query produces didYouMean");
    assert.ok(
      misspelled.outcome.rows.some(
        (r) => r.form === "நடத்து" || r.form === misspelled.outcome.didYouMean,
      ),
      "misspelled Tamil query returns fuzzy suggestions",
    );
    assert.ok(
      (misspelled.featureAbbreviations?.standard.length ?? 0) > 90,
      "featureAbbreviations loaded from inventory",
    );

    const gloss = await api.searchMorphemes({ query: "past" });
    assert.strictEqual(gloss.kind, "ok");
    assert.ok(gloss.outcome.totalMatched > 0, "partial gloss 'past' finds morphemes");

    const feat = await api.searchMorphemes({ query: "vform:inf" });
    assert.strictEqual(feat.kind, "ok");
    assert.ok(
      feat.outcome.rows.some((r) => r.features?.includes("vform:inf")),
      "feature label 'vform:inf' finds matching suffix",
    );

    const bySlot = await api.searchMorphemes({ query: "", slot: "medial-tense" });
    assert.strictEqual(bySlot.kind, "ok");
    assert.ok(bySlot.outcome.rows.length > 0);
    for (const r of bySlot.outcome.rows) assert.strictEqual(r.slot, "medial-tense");

    // Warm keystroke latency budget (median < 50 ms; see warmMedian for the samples it takes)
    for (const q of ["ச", "செ", "செல்", "past", "3SG"]) {
      const { median, samples } = await warmMedian(async () => {
        const t0 = performance.now();
        const r = await api.searchMorphemes({ query: q, limit: 50 });
        const took = performance.now() - t0;
        assert.strictEqual(r.kind, "ok");
        return took;
      }, 50);
      console.log(
        `[integration] lexiconSearch("${q}") median ${median.toFixed(1)} ms (samples: ${samples.map((s) => s.toFixed(1)).join(", ")})`,
      );
      assert.ok(
        median < 50,
        `warm keystroke "${q}" median took ${median.toFixed(1)} ms (budget 50 ms)`,
      );
    }

    // Setting vern.morphemes.showFullFeatureNames updates searchState live
    await setSetting("morphemes.showFullFeatureNames", true);
    assert.strictEqual(api.searchState().showFullFeatureNames, true);
    await setSetting("morphemes.showFullFeatureNames", false);
    assert.strictEqual(api.searchState().showFullFeatureNames, false);

    // Capture light and dark screenshots of the Search view with the MorphemePicker dropdown open
    const others = ["vern.words", "vern.rootFinder", "vern.buildWord"];
    await vscode.commands.executeCommand("vscode.moveViews", {
      viewIds: others,
      destinationId: "workbench.panel.markers",
    });
    await vscode.commands.executeCommand("workbench.action.closePanel");
    await vscode.commands.executeCommand("vern.searchView.focus");
    const callsBefore = api.rpcCalls.filter((c) => c === "search.morphemes").length;
    api.openMorphemePicker({ query: "inff", limit: 8 });
    await until(
      () => api.rpcCalls.filter((c) => c === "search.morphemes").length > callsBefore,
      "MorphemePicker to query search.morphemes for screenshot",
      30_000,
    );
    await takeScreenshot("find-a-morpheme", { theme: "both", settleMs: 2000 });
    api.openMorphemePicker(undefined);
    await vscode.commands.executeCommand("vscode.moveViews", {
      viewIds: others,
      destinationId: "workbench.view.extension.vern",
    });
    await vscode.commands.executeCommand("workbench.view.extension.vern");
  });

  test("Build a Word: builds செல் + past + 3SG.M via templates & generate, asserts surface/spans, and captures screenshots (#292)", async () => {
    // Ensure the Build a Word webview is mounted before mutating state so vern.changed refreshes it deterministically
    // whether retainContextWhenHidden already kept it alive from an earlier test or not.
    await vscode.commands.executeCommand("vern.buildWord.focus");
    await until(
      () => api.rpcCalls.filter((c) => c === "buildWord.current").length >= 1,
      "Build a Word webview to mount and fetch initial buildWord.current",
      30_000,
    );

    const roots = await api.searchMorphemes({ query: "செல்", kind: "root" });
    assert.strictEqual(roots.kind, "ok", JSON.stringify(roots));
    const goRoot = roots.outcome.rows.find((r) => r.gloss === "go");
    assert.ok(goRoot?.entryGuid && goRoot?.msaGuid, "found root செல் ('go') with MSA");

    await api.buildWordSetRoot({
      key: `${goRoot.entryGuid}:${goRoot.msaGuid}#1`,
      entryGuid: goRoot.entryGuid,
      msaGuid: goRoot.msaGuid,
      form: goRoot.form,
      gloss: goRoot.gloss,
      category: goRoot.category,
      kind: "root",
    });

    const st1 = api.buildWordState();
    assert.ok(st1.templates && st1.templates.templates.length > 0, "templates loaded for verb");
    const tv = st1.templates.templates.find((t) => t.name === "T-V");
    assert.ok(tv, "T-V template present");
    const medialTense = tv.slots.find((s) => s.name === "medial-tense");
    const terminalPng = tv.slots.find((s) => s.name === "terminal-PNG");
    const pstAffix = medialTense?.affixes.find((a) => a.gloss === "PST" && a.forms.includes("-ற"));
    const m3Affix = terminalPng?.affixes.find(
      (a) => a.gloss?.startsWith("3SG.M") && a.forms.includes("-ான்"),
    );
    assert.ok(pstAffix?.entryGuid && pstAffix?.msaGuid, "found PST affix in medial-tense");
    assert.ok(m3Affix?.entryGuid && m3Affix?.msaGuid, "found 3SG.M affix in terminal-PNG");

    const callsBefore = api.rpcCalls.filter((c) => c === "buildWord.current").length;
    await api.buildWordSetAffixes([
      {
        key: `${pstAffix.entryGuid}:${pstAffix.msaGuid}#1`,
        entryGuid: pstAffix.entryGuid,
        msaGuid: pstAffix.msaGuid,
        form: pstAffix.forms.join(" / "),
        gloss: pstAffix.gloss,
        category: goRoot.category,
        slot: "medial-tense",
      },
      {
        key: `${m3Affix.entryGuid}:${m3Affix.msaGuid}#2`,
        entryGuid: m3Affix.entryGuid,
        msaGuid: m3Affix.msaGuid,
        form: m3Affix.forms.join(" / "),
        gloss: m3Affix.gloss,
        category: goRoot.category,
        slot: "terminal-PNG",
      },
    ]);

    const st2 = api.buildWordState();
    const hitSeed = st2.outcome?.seeds.find((s) => s.surfaces.length > 0);
    assert.ok(hitSeed, "at least one seed produced a surface");
    const surf = hitSeed.surfaces[0];
    assert.strictEqual(surf?.surface, "சென்றான்");
    assert.strictEqual(surf?.attested, true, "சென்றான் attested in integration workspace");

    const ms = surf?.morphSpans?.[0];
    assert.ok(ms, "morphSpans present");
    const nfd = surf.normalized ?? surf.surface;
    const itemToChip = st2.itemToChip ?? [-1, 1, 0];
    const spanTextForChip = (chipIdx: number) => {
      const item = itemToChip.indexOf(chipIdx);
      const m = ms.morphemes.find((x) => x.item === item);
      const offsets =
        m?.spans?.map((r) => r.offsets).filter((o): o is [number, number] => o !== null) ?? [];
      return utf8OffsetsToUtf16(
        nfd,
        offsets.map(([start, end]) => ({ start, end })),
      )
        .map((u) => nfd.slice(u.start, u.end))
        .join("");
    };
    assert.strictEqual(spanTextForChip(-1), "சென்");
    assert.strictEqual(spanTextForChip(0), "ற");
    assert.strictEqual(spanTextForChip(1), "ான்");

    // Capture light and dark screenshots of the Build a Word view
    const others = ["vern.searchView", "vern.words", "vern.rootFinder"];
    await vscode.commands.executeCommand("vscode.moveViews", {
      viewIds: others,
      destinationId: "workbench.panel.markers",
    });
    await vscode.commands.executeCommand("workbench.action.closePanel");
    await vscode.commands.executeCommand("vern.buildWord.focus");
    await until(
      () => api.rpcCalls.filter((c) => c === "buildWord.current").length > callsBefore,
      "Build a Word webview to fetch buildWord.current for screenshot",
      30_000,
    );
    await takeScreenshot("build-a-word", { theme: "both", settleMs: 2000 });
    await vscode.commands.executeCommand("vscode.moveViews", {
      viewIds: others,
      destinationId: "workbench.view.extension.vern",
    });
    await vscode.commands.executeCommand("workbench.view.extension.vern");
  });

  const policyClears = () =>
    api.outputTrace().filter((l) => l.includes("no longer has a workspace text policy"));
  /**
   * Call before the policy file is written, and wait for `reported` before deleting it: VS Code's watcher reports
   * nothing at all for a file made and deleted within one of its windows, so vern would never hear of it (#669).
   */
  const watchPolicy = () => {
    const watcher = vscode.workspace.createFileSystemWatcher("**/.pangloss/text-policy.ta.toml");
    let seen = false;
    const see = () => {
      seen = true;
    };
    watcher.onDidCreate(see);
    watcher.onDidChange(see);
    return { reported: () => seen, dispose: () => watcher.dispose() };
  };

  test("Vern: Text Policy turns a switch on in .pangloss/text-policy.ta.toml, PanGloss takes it at once, and deleting the file takes it back (#523)", async () => {
    const policyFile = join(m.workspace, ".pangloss", "text-policy.ta.toml");
    rmSync(policyFile, { force: true });
    // The engine must be up: a serve that is up is sent the file at once; one that starts later reads it itself.
    const doc = await vscode.workspace.openTextDocument(file(m.story.file));
    await vscode.window.showTextDocument(doc);
    await until(() => api.spellStatusText() === "$(check) Spell: on", "Spell: on", 120_000);
    const sent = () =>
      api.outputTrace().filter((l) => l.includes("now holds the workspace text policy")).length;
    const before = sent();

    const watched = watchPolicy();
    // The command resolves when the picker closes, so it is not awaited here.
    const closed = vscode.commands.executeCommand("vern.textPolicy.edit");
    await sleep(1500);
    // The rows come in PanGloss's order (allCaps, camelCase, digitMixed, emails, ...): the fourth is "Email addresses".
    for (let i = 0; i < 3; i++)
      await vscode.commands.executeCommand("workbench.action.quickOpenSelectNext");
    await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
    await until(() => existsSync(policyFile), "the policy file to be written", 30_000);
    const text = readFileSync(policyFile, "utf8");
    assert.match(text, /^format = "pangloss-text-policy\/v1"\nlanguage = "ta"\n/);
    assert.match(
      text,
      /\[non_word_rules\]\nemails = (true|false)\n$/,
      "only the one key is written",
    );
    // The picker's write reached the running serve (PanGloss answered `changed`), and the picker shows where the value comes from.
    await until(() => sent() > before, "the running serve to take the policy", 30_000);
    await takeScreenshot("text-policy", { theme: "both", settleMs: 2000 });
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    await closed;

    // Deleting the file outside the picker is seen by the watcher and takes the policy back.
    await until(watched.reported, "the watcher to report the policy file", 30_000);
    watched.dispose();
    // By line, not by count: the trace keeps its last 200 lines, so an older one can drop out as the new one lands.
    const clearsBefore = policyClears();
    rmSync(policyFile, { force: true });
    await until(
      () => policyClears().some((l) => !clearsBefore.includes(l)),
      "the watcher to clear the policy",
      30_000,
    );
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  test("Vern: Text Policy adds a word-joining character and an equivalent spelling as sparse deltas, the running PanGloss takes it, and the lists show as rows (#533)", async () => {
    const policyFile = join(m.workspace, ".pangloss", "text-policy.ta.toml");
    rmSync(policyFile, { force: true });
    const doc = await vscode.workspace.openTextDocument(file(m.story.file));
    await vscode.window.showTextDocument(doc);
    await until(() => api.spellStatusText() === "$(check) Spell: on", "Spell: on", 120_000);
    const sent = () =>
      api.outputTrace().filter((l) => l.includes("now holds the workspace text policy")).length;
    const before = sent();

    const watched = watchPolicy();
    // The same write the picker's prompt makes; the command resolves when the picker closes, so it is not awaited here.
    const closed = vscode.commands.executeCommand("vern.textPolicy.edit", {
      add: [
        { list: "joiners", value: "'" },
        { rule: { id: "saltillo", from: "ʼ", to: "'", note: "epenthetic glottal" } },
      ],
    });
    // One write per added value: the file is there after the first, so wait for the last.
    await until(
      () => existsSync(policyFile) && readFileSync(policyFile, "utf8").includes("saltillo"),
      "both values to be written",
      30_000,
    );
    assert.strictEqual(
      readFileSync(policyFile, "utf8"),
      'format = "pangloss-text-policy/v1"\nlanguage = "ta"\n\n[segmentation.joiners]\nadd = ["\'"]\n\n[normalization.equivalences]\nadd = [\n  { id = "saltillo", from = "ʼ", to = "\'", note = "epenthetic glottal" },\n]\n',
      "sparse add deltas, not full lists",
    );
    // PanGloss took the file (it answered `changed`); packages/engine/test/live/tam-text-policy.test.ts asserts that a real
    // PanGloss then reports the joiner with source workspace.
    await until(() => sent() > before, "the running serve to take the policy", 30_000);
    // The picker is shown only once every value is applied, and closing it before that does nothing.
    let open = true;
    void closed.then(() => {
      open = false;
    });
    await until(
      () => {
        if (open) void vscode.commands.executeCommand("workbench.action.closeQuickOpen");
        return !open;
      },
      "the picker to close",
      30_000,
    );
    await until(watched.reported, "the watcher to report the policy file", 30_000);
    watched.dispose();
    const clearsBefore = policyClears();
    rmSync(policyFile, { force: true });
    await until(
      () => policyClears().some((l) => !clearsBefore.includes(l)),
      "the watcher to clear the policy",
      30_000,
    );
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  test("Vern: Text Policy reorders contact_languages.ordered, edits an equivalence in place, and edits a hand-written full-array list (#551, #552, #553)", async () => {
    const policyFile = join(m.workspace, ".pangloss", "text-policy.ta.toml");
    rmSync(policyFile, { force: true });
    const doc = await vscode.workspace.openTextDocument(file(m.story.file));
    await vscode.window.showTextDocument(doc);
    await until(() => api.spellStatusText() === "$(check) Spell: on", "Spell: on", 120_000);
    // `outputTrace()` is a 200-line ring buffer, so compare against a snapshot Set rather than array length or index.
    const traceSince = (seen: Set<string>) => api.outputTrace().filter((l) => !seen.has(l));
    const holdsSince = (seen: Set<string>) =>
      traceSince(seen).some((l) => l.includes("now holds the workspace text policy"));

    const closePicker = async (closed: Thenable<unknown>) => {
      let open = true;
      void closed.then(() => {
        open = false;
      });
      await until(
        () => {
          if (open) void vscode.commands.executeCommand("workbench.action.closeQuickOpen");
          return !open;
        },
        "the picker to close",
        30_000,
      );
    };

    const watched1 = watchPolicy();
    // 1. Hand-written full-array lists + reordering + in-place equivalence edit (#551, #552, #553).
    const initialTrace = new Set(api.outputTrace());
    mkdirSync(dirname(policyFile), { recursive: true });
    writeFileSync(
      policyFile,
      'format = "pangloss-text-policy/v1"\nlanguage = "ta"\n\n[segmentation]\njoiners = ["\'"]\n\n[contact_languages]\nordered = ["en", "fr"]\n\n[[normalization.equivalences]]\nid = "saltillo"\nfrom = "ʼ"\nto = "\'"\nnote = "glottal"\n',
    );
    await until(
      watched1.reported,
      "the watcher to report the hand-written full-array file",
      30_000,
    );
    await until(
      () => holdsSince(initialTrace),
      "PanGloss to load the initial full-array policy",
      30_000,
    );

    const trace1 = new Set(api.outputTrace());
    const closed1 = vscode.commands.executeCommand("vern.textPolicy.edit", {
      edit: [
        { list: "joiners", op: "add", value: "-" },
        { list: "contactLanguages", op: "replace", values: ["fr", "en"] },
        {
          list: "equivalences",
          op: "update",
          rule: { id: "saltillo", from: "ʼ", to: "ʔ", note: "updated" },
        },
      ],
    });
    await until(
      () => existsSync(policyFile) && readFileSync(policyFile, "utf8").includes('note = "updated"'),
      "all three in-place edits to be written",
      30_000,
    );
    assert.strictEqual(
      readFileSync(policyFile, "utf8"),
      'format = "pangloss-text-policy/v1"\nlanguage = "ta"\n\n[segmentation]\njoiners = ["\'", "-"]\n\n[contact_languages]\nordered = ["fr", "en"]\n\n[[normalization.equivalences]]\nid = "saltillo"\nfrom = "ʼ"\nto = "ʔ"\nnote = "updated"\n',
      "full-array and [[normalization.equivalences]] forms preserved in place",
    );
    await until(
      () => holdsSince(trace1),
      "PanGloss to accept the updated full-array policy",
      30_000,
    );
    await closePicker(closed1);
    assert.ok(
      !traceSince(trace1).some((l) => l.includes("did not take")),
      "PanGloss must accept the full-array in-place edits without refusal",
    );
    watched1.dispose();

    // 2. Reordering from no file writes [contact_languages.ordered] replace, and editing a lower-layer rule writes remove+add (#551, #552).
    const clearsBefore = new Set(policyClears());
    rmSync(policyFile, { force: true });
    await until(
      () => policyClears().some((l) => !clearsBefore.has(l)),
      "the watcher to clear the first policy",
      30_000,
    );
    const watched2 = watchPolicy();
    const trace2 = new Set(api.outputTrace());
    const closed2 = vscode.commands.executeCommand("vern.textPolicy.edit", {
      edit: [
        { list: "contactLanguages", op: "replace", values: ["en", "fr"] },
        {
          list: "equivalences",
          op: "update",
          rule: { id: "saltillo", from: "ʼ", to: "ʔ", note: "replaced" },
        },
      ],
    });
    await until(
      () =>
        existsSync(policyFile) &&
        readFileSync(policyFile, "utf8").includes('remove = ["saltillo"]'),
      "replace and remove+add edits to be written",
      30_000,
    );
    assert.strictEqual(
      readFileSync(policyFile, "utf8"),
      'format = "pangloss-text-policy/v1"\nlanguage = "ta"\n\n[contact_languages.ordered]\nreplace = ["en", "fr"]\n\n[normalization.equivalences]\nadd = [\n  { id = "saltillo", from = "ʼ", to = "ʔ", note = "replaced" },\n]\nremove = ["saltillo"]\n',
      "replace form for reorder and remove+add with same id for equivalence update",
    );
    await until(
      () => holdsSince(trace2),
      "PanGloss to accept the replace and remove+add policy",
      30_000,
    );
    await closePicker(closed2);
    assert.ok(
      !traceSince(trace2).some((l) => l.includes("did not take")),
      "PanGloss must accept the replace and remove+add edits without refusal",
    );
    await until(watched2.reported, "the watcher to report the second policy file", 30_000);
    watched2.dispose();

    const clearsAfter = new Set(policyClears());
    rmSync(policyFile, { force: true });
    await until(
      () => policyClears().some((l) => !clearsAfter.has(l)),
      "the watcher to clear the second policy",
      30_000,
    );
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  test("Edit Policy Rule on a real policy row of the Words view opens the Text Policy picker on that rule's switch (#525)", async () => {
    const policyFile = join(m.workspace, ".pangloss", "text-policy.ta.toml");
    const note = join(m.workspace, "policy-525.md");
    const word = "QZXVNASA";
    writeFileSync(
      policyFile,
      'format = "pangloss-text-policy/v1"\nlanguage = "ta"\n\n[non_word_rules]\nall_caps = true\n',
    );
    writeFileSync(note, `${word} ${word}\n`);
    try {
      // An earlier test removed the Words view to give Search the room, so it cannot be focused: Refresh reads the
      // folder and classifies it all the same.
      await vscode.commands.executeCommand("vern.words.refresh");
      const rowOf = () => {
        for (const l of api.wordsView().languages)
          for (const g of l.groups) {
            const row = g.words.find((w) => w.word === word);
            if (row) return { project: l.project, group: g.key, row };
          }
        return undefined;
      };
      // PanGloss's classify answers `non-word` for it under the `policy.all-caps` rule once the file is in force.
      await until(
        () => api.wordsScans().settled && rowOf()?.row.verdict.ruleId === "policy.all-caps",
        "the Words view to classify the all-caps word by its policy rule",
        300_000,
      );
      const found = rowOf();
      assert.ok(found);
      assert.strictEqual(found.row.verdict.bucket, "non-word");
      assert.match(api.wordFlags(found.project, word) ?? "", /vern\.policyRule/);
      assert.ok(
        api.wordWhy(found.project, word).includes("Rule: ALL-CAPS words"),
        "the row names the rule as the Text Policy picker does",
      );
      const closed = vscode.commands.executeCommand("vern.words.editPolicyRule", {
        kind: "word",
        project: found.project,
        group: found.group,
        row: found.row,
      });
      await sleep(1500);
      // No arrow keys: the picker opened with "ALL-CAPS words" highlighted, and Enter flips it from on to off.
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      await until(
        () => /all_caps = false\n/.test(readFileSync(policyFile, "utf8")),
        "the all_caps switch to be written off",
        30_000,
      );
      assert.match(readFileSync(policyFile, "utf8"), /\[non_word_rules\]\nall_caps = false\n$/);
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      await closed;
    } finally {
      rmSync(policyFile, { force: true });
      rmSync(note, { force: true });
    }
  });

  test("a file beside a long active file is not held up, and a file that is not on screen waits for it (#583)", async () => {
    // Outside the workspace, so the Words view of the later tests never reads these.
    const dir = mkdtempSync(join(tmpdir(), "vern-583-"));
    // Twenty thousand different strings, so that the check of the long file lasts while the others open.
    const letters = [..."கசடதபறமநணல"];
    const word = (i: number) => [...String(i).padStart(5, "0")].map((d) => letters[+d]).join("");
    const long = join(dir, "long.md");
    writeFileSync(
      long,
      Array.from({ length: 1000 }, (_, p) =>
        Array.from({ length: 20 }, (_, w) => word(p * 20 + w)).join(" "),
      ).join("\n\n"),
    );
    const note = (name: string) => {
      writeFileSync(join(dir, name), `${m.wordList.misspelling}\n`);
      return vscode.workspace.openTextDocument(join(dir, name));
    };
    try {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      const active = await vscode.workspace.openTextDocument(long);
      await vscode.window.showTextDocument(active, vscode.ViewColumn.One);
      const found = () => api.spellFindings(active.uri).length;
      await until(() => found() > 0, "the long file's check to be under way", 300_000);

      // Not shown first: it is scheduled ahead of the one beside, and still comes after the long file.
      const hidden = await note("hidden.md");
      const beside = await note("beside.md");
      await vscode.window.showTextDocument(beside, {
        viewColumn: vscode.ViewColumn.Two,
        preserveFocus: true,
      });
      await until(() => api.spellFindings(beside.uri).length > 0, "the file beside", 300_000);
      const whenBeside = found();
      await until(() => api.spellFindings(hidden.uri).length > 0, "the hidden file", 300_000);
      const whenHidden = found();
      await sleep(5000);
      assert.ok(whenBeside < found(), `the file beside waited for all ${found()} findings`);
      assert.strictEqual(whenHidden, found(), "the hidden file did not wait for the active one");
    } finally {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a text policy file PanGloss refuses after a hand edit is warned about once, and left as written (#660)", async () => {
    const policyFile = join(m.workspace, ".pangloss", "text-policy.ta.toml");
    // A switch is true or false: PanGloss does not take a word for it.
    const written =
      'format = "pangloss-text-policy/v1"\nlanguage = "ta"\n\n[non_word_rules]\nemails = "yes"\n';
    rmSync(policyFile, { force: true });
    const doc = await vscode.workspace.openTextDocument(file(m.story.file));
    await vscode.window.showTextDocument(doc);
    await until(() => api.spellStatusText() === "$(check) Spell: on", "Spell: on", 120_000);
    await vscode.commands.executeCommand("notifications.clearAll");

    // Heard, and still shown: the picture is of the real notification.
    const window = vscode.window as unknown as {
      showWarningMessage(message: string): Thenable<unknown>;
    };
    const original = window.showWarningMessage;
    const warnings: string[] = [];
    window.showWarningMessage = (message) => {
      warnings.push(message);
      return original.call(vscode.window, message);
    };
    const refusals = () =>
      api.outputTrace().filter((l) => l.includes("PanGloss did not take the text policy")).length;
    try {
      writeFileSync(policyFile, written);
      await until(() => warnings.length > 0, "the warning", 30_000);
      await takeScreenshot("text-policy-refused", {
        theme: "both",
        settleMs: 2000,
        keepNotifications: true,
      });
      // Saved again unchanged: PanGloss refuses it again, and it has been said.
      const sent = refusals();
      writeFileSync(policyFile, written);
      await until(() => refusals() > sent, "PanGloss to refuse the second save", 30_000);
      await sleep(1000);
      assert.strictEqual(warnings.length, 1, warnings.join(" | "));
      assert.match(
        warnings[0] ?? "",
        /^Vern: PanGloss did not take \.pangloss\/text-policy\.ta\.toml: /,
      );
      assert.strictEqual(readFileSync(policyFile, "utf8"), written, "a hand edit is not undone");
    } finally {
      window.showWarningMessage = original;
      rmSync(policyFile, { force: true });
      await vscode.commands.executeCommand("notifications.clearAll");
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    }
  });

  /** Collects Vern's warnings, which are still shown; `restore` puts the window back. */
  const hearWarnings = () => {
    const window = vscode.window as unknown as {
      showWarningMessage(message: string): Thenable<unknown>;
    };
    const original = window.showWarningMessage;
    const warnings: string[] = [];
    window.showWarningMessage = (message) => {
      warnings.push(message);
      return original.call(vscode.window, message);
    };
    return {
      warnings,
      restore: () => {
        window.showWarningMessage = original;
      },
    };
  };

  test("a text policy file already wrong when the grammar starts is warned about, and a restart does not repeat it (#674)", async () => {
    const policyFile = join(m.workspace, ".pangloss", "text-policy.ta.toml");
    const atLoad = () =>
      api.outputTrace().filter((l) => l.includes("text policy not sent after start"));
    /** Closing the project stops its serve; picking it again and opening a text starts one. */
    const close = async () => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("vern.closeProject");
    };
    const start = async () => {
      const before = atLoad();
      await vscode.commands.executeCommand("vern.pickProject", { path: m.project });
      const doc = await vscode.workspace.openTextDocument(file(m.story.file));
      await vscode.window.showTextDocument(doc);
      await until(
        () => atLoad().some((l) => !before.includes(l)),
        "PanGloss to refuse the file while the grammar loads",
        120_000,
      );
    };
    rmSync(policyFile, { force: true });
    // No serve is up when the file is written, so the watcher has nobody to send it to.
    await close();
    await sleep(2000);
    const heard = hearWarnings();
    try {
      writeFileSync(
        policyFile,
        'format = "pangloss-text-policy/v1"\nlanguage = "ta"\n\n[non_word_rules]\nurls = "yes"\n',
      );
      await sleep(2000);
      assert.deepStrictEqual(heard.warnings, [], "nothing to say while no grammar is up");
      await start();
      await until(() => heard.warnings.length > 0, "the warning", 30_000);
      await close();
      await start();
      await sleep(2000);
      assert.strictEqual(heard.warnings.length, 1, heard.warnings.join(" | "));
      assert.match(
        heard.warnings[0] ?? "",
        /^Vern: PanGloss did not take \.pangloss\/text-policy\.ta\.toml: /,
      );
    } finally {
      heard.restore();
      rmSync(policyFile, { force: true });
      // A failure between a close and a pick must not leave the later tests without a project.
      await vscode.commands.executeCommand("vern.pickProject", { path: m.project });
      await vscode.commands.executeCommand("notifications.clearAll");
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    }
  });

  test("a .pangloss folder that arrives with its text policy file is taken, and given up when the folder goes (#682)", async () => {
    const folder = join(m.workspace, ".pangloss");
    const doc = await vscode.workspace.openTextDocument(file(m.story.file));
    await vscode.window.showTextDocument(doc);
    await until(() => api.spellStatusText() === "$(check) Spell: on", "Spell: on", 120_000);
    // Beside the workspace, so that a rename moves the folder in whole, as one event.
    const aside = mkdtempSync(join(dirname(m.workspace), "policy-aside-"));
    const arriving = join(aside, "arriving");
    const taken = () =>
      api.outputTrace().filter((l) => l.includes("now holds the workspace text policy"));
    try {
      if (existsSync(folder)) renameSync(folder, join(aside, "before"));
      mkdirSync(arriving);
      writeFileSync(
        join(arriving, "text-policy.ta.toml"),
        'format = "pangloss-text-policy/v1"\nlanguage = "ta"\n\n[non_word_rules]\nemails = true\n',
      );
      await sleep(2000);
      const before = taken();
      renameSync(arriving, folder);
      await until(
        () => taken().some((l) => !before.includes(l)),
        "PanGloss to take the file that came with its folder",
        30_000,
      );
      // Another folder put in its place in one go: VS Code reports only that `.pangloss` changed.
      const next = join(aside, "next");
      mkdirSync(next);
      writeFileSync(
        join(next, "text-policy.ta.toml"),
        'format = "pangloss-text-policy/v1"\nlanguage = "ta"\n\n[non_word_rules]\nurls = true\n',
      );
      await sleep(2000);
      const beforeSwap = taken();
      renameSync(folder, join(aside, "old"));
      renameSync(next, folder);
      await until(
        () => taken().some((l) => !beforeSwap.includes(l)),
        "PanGloss to take the file of the folder put in its place",
        30_000,
      );
      const clearsBefore = policyClears();
      renameSync(folder, arriving);
      await until(
        () => policyClears().some((l) => !clearsBefore.includes(l)),
        "PanGloss to give the policy up with the folder",
        30_000,
      );
    } finally {
      rmSync(folder, { recursive: true, force: true });
      if (existsSync(join(aside, "before"))) renameSync(join(aside, "before"), folder);
      else mkdirSync(folder, { recursive: true });
      rmSync(aside, { recursive: true, force: true });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    }
  });

  test("a .pangloss folder that arrives, is swapped or goes gives and takes back its word list and added roots (#689)", async () => {
    const folder = join(m.workspace, ".pangloss");
    const note = join(m.workspace, "folder-689.md");
    const listed = m.wordList.misspelling;
    // A Tamil string the sample grammar does not know, and takes as a noun stem.
    const root = "ரொட்டா";
    const aside = mkdtempSync(join(dirname(m.workspace), "lists-aside-"));
    const at = (name: string) => join(aside, name);
    try {
      writeFileSync(note, `${listed} ${root}\n`);
      const doc = await vscode.workspace.openTextDocument(note);
      await vscode.window.showTextDocument(doc);
      const marked = () => api.spellFindings(doc.uri).map((f) => f.word);
      const marks = (...words: string[]) =>
        until(
          () => marked().join() === words.join(),
          `${words.join() || "nothing"} marked, not ${marked().join()}`,
          60_000,
        );
      if (existsSync(folder)) renameSync(folder, at("before"));
      await marks(listed, root);

      // The roots file as Add Root writes it, then taken away: the folder's files arrive with it below.
      const index = api.getIndex();
      assert.ok(index);
      const noun = classPickerFromIndex(index, "en").find((c) => c.label === "Noun");
      await vscode.commands.executeCommand("vern.addRoot", {
        stem: root,
        classId: noun?.signature.pos?.id,
      });
      await marks(listed);
      mkdirSync(at("shared"));
      cpSync(join(folder, "roots.ta.json"), join(at("shared"), "roots.ta.json"));
      writeFileSync(
        join(at("shared"), "word-lists.ta.toml"),
        `format = "pangloss-word-lists/v2"\nlanguage = "ta"\naccepted = ["${listed.normalize("NFD")}"]\nignored = []\n`,
      );
      rmSync(folder, { recursive: true });
      await marks(listed, root);

      // It arrives, as with a first pull.
      renameSync(at("shared"), folder);
      await marks();
      // Another folder put in its place in one go: VS Code reports only that `.pangloss` changed.
      mkdirSync(at("empty"));
      await sleep(2000);
      renameSync(folder, at("shared"));
      renameSync(at("empty"), folder);
      await marks(listed, root);
      await sleep(2000);
      renameSync(folder, at("empty"));
      renameSync(at("shared"), folder);
      await marks();
      // And it goes.
      renameSync(folder, at("shared"));
      await marks(listed, root);
    } finally {
      rmSync(folder, { recursive: true, force: true });
      if (existsSync(at("before"))) renameSync(at("before"), folder);
      else mkdirSync(folder, { recursive: true });
      rmSync(aside, { recursive: true, force: true });
      rmSync(note, { force: true });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    }
  });

  test("a number has no squiggle and is not an unknown word, until no_letter = false in the text policy (#524, PanGloss#1528)", async () => {
    const policyFile = join(m.workspace, ".pangloss", "text-policy.ta.toml");
    const note = join(m.workspace, "numbers-524.md");
    const number = "987654";
    rmSync(policyFile, { force: true });
    // A real Tamil word of the corpus beside the number, so a check that answered nothing at all cannot pass.
    writeFileSync(note, `${m.wordList.misspelling} ${number}\n`);
    const rowOf = () => {
      for (const l of api.wordsView().languages)
        for (const g of l.groups) {
          const row = g.words.find((w) => w.word === number);
          if (row) return { group: g.key, row };
        }
      return undefined;
    };
    try {
      const doc = await vscode.workspace.openTextDocument(note);
      await vscode.window.showTextDocument(doc);
      const marked = () => api.spellFindings(doc.uri).map((f) => f.word);
      await until(
        () => marked().includes(m.wordList.misspelling),
        "the Tamil word marked",
        120_000,
      );
      assert.deepStrictEqual(marked(), [m.wordList.misspelling], "the number is not marked");
      await vscode.commands.executeCommand("vern.words.refresh");
      await until(
        () => api.wordsScans().settled && rowOf()?.row.verdict.ruleId === "policy.no-letter",
        "the Words view to classify the number by the no-letter rule",
        300_000,
      );
      assert.strictEqual(rowOf()?.group, "undecided", "a number is not an unknown word");

      writeFileSync(
        policyFile,
        'format = "pangloss-text-policy/v1"\nlanguage = "ta"\n\n[non_word_rules]\nno_letter = false\n',
      );
      await until(
        () => marked().includes(number),
        "the number marked with no_letter = false",
        120_000,
      );
      await vscode.commands.executeCommand("workbench.actions.view.problems");
      await takeScreenshot("text-policy-numbers", { theme: "both", settleMs: 2000 });
      await vscode.commands.executeCommand("workbench.action.closePanel");

      rmSync(policyFile, { force: true });
      await until(() => !marked().includes(number), "the number quiet again", 120_000);
    } finally {
      rmSync(policyFile, { force: true });
      rmSync(note, { force: true });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    }
  });

  test("Add Root on several words of the Unknown group: one class, a list to untick, and they leave Unknown (vern#541)", async function () {
    this.timeout(900_000);
    // Tamil strings the sample grammar does not know, and that it takes as noun stems. Said many times, they are the
    // first rows of Unknown and next to each other.
    const words = ["ரொட்டா", "கடிகாரன்ப", "மிளகூ", "பலகூடு"];
    const dir = join(m.workspace, "bulk-541");
    const rootsFile = join(m.workspace, ".pangloss", "roots.ta.json");
    const before = existsSync(rootsFile) ? readFileSync(rootsFile) : undefined;
    rmSync(rootsFile, { force: true });
    const stepAside = ["vern.rootFinder", "vern.buildWord"];
    const stems = (): string[] =>
      existsSync(rootsFile)
        ? (JSON.parse(readFileSync(rootsFile, "utf8")).entries as { stem: string }[])
            .map((e) => e.stem)
            .sort()
        : [];
    const unknown = () =>
      api
        .wordsView()
        .languages.flatMap((l) =>
          l.groups
            .filter((g) => g.key === "unknown")
            .flatMap((g) =>
              g.words.map((row) => ({ kind: "word", project: l.project, group: g.key, row })),
            ),
        );
    const nodeOf = (word: string) => unknown().find((n) => n.row.word === word);
    try {
      mkdirSync(dir, { recursive: true });
      // Not opened in an editor: an open file would start a spell check of it.
      writeFileSync(
        join(dir, "new-words.txt"),
        words.map((w, i) => `${w} `.repeat(400 - i)).join("\n"),
      );
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("workbench.action.closePanel");
      for (const id of stepAside) await vscode.commands.executeCommand(`${id}.removeView`);
      await vscode.commands.executeCommand("vern.words.refresh");
      await until(
        () => api.wordsScans().settled && words.every((w) => nodeOf(w) !== undefined),
        "the new words to be listed under Unknown",
        300_000,
      );
      const project = nodeOf(words[0] as string)?.project;
      assert.ok(project);
      // The class picker lists the project's classes in this order; "Noun" is chosen with the arrow keys.
      const index = api.getIndex();
      assert.ok(index);
      const noun = classPickerFromIndex(index, "en").findIndex((c) => c.label === "Noun");
      assert.ok(noun >= 0, "the sample has a Noun class");
      const chooseNoun = async () => {
        for (let i = 0; i < noun; i++)
          await vscode.commands.executeCommand("workbench.action.quickOpenSelectNext");
        await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      };

      await vscode.commands.executeCommand("vern.words.reveal", { project, word: words[0] });
      for (let i = 1; i < words.length; i++) {
        // The revealed word is expanded, so its reason and file lines are collapsed away before stepping down.
        if (i === 1) await vscode.commands.executeCommand("list.collapse");
        await vscode.commands.executeCommand("list.expandSelectionDown");
      }
      await until(
        () => api.wordsSelection().length === words.length,
        `the four words to be selected, not ${api.wordsSelection().join()}`,
        10_000,
      );
      assert.deepStrictEqual([...api.wordsSelection()].sort(), [...words].sort());
      await takeScreenshot("words-add-roots-select", { theme: "both", settleMs: 2500 });

      // What a right-click on a selected row passes: the row, and every selected row.
      const rows = words.map((w) => nodeOf(w));
      const adding = vscode.commands.executeCommand<{
        added: string[];
        addedIds: string[];
        refused: unknown[];
      }>("vern.words.addRoot", rows[0], rows);
      await takeScreenshot("words-add-roots-class", { theme: "both", settleMs: 1500 });
      await chooseNoun();
      await sleep(1000);
      assert.deepStrictEqual(stems(), [], "nothing is written before the list is confirmed");
      await takeScreenshot("words-add-roots-confirm", { theme: "both", settleMs: 1500 });
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      const outcome = await adding;
      assert.deepStrictEqual(outcome?.refused, []);
      assert.deepStrictEqual([...(outcome?.added ?? [])].sort(), [...words].sort());
      assert.strictEqual(outcome?.addedIds.length, words.length);
      assert.deepStrictEqual(stems(), [...words].sort());
      await until(
        () => api.wordsView().status === "done" && words.every((w) => nodeOf(w) === undefined),
        "the added words to leave Unknown",
        120_000,
      );
      // The toast has timed out by now; the notification list still holds the summary.
      await vscode.commands.executeCommand("notifications.showList");
      await takeScreenshot("words-add-roots-done", {
        theme: "both",
        settleMs: 2500,
        keepNotifications: true,
      });

      // Escape at the list adds nothing.
      await vscode.commands.executeCommand("notifications.clearAll");
      await vscode.commands.executeCommand("notifications.hideList");
      const [a, b] = unknown();
      assert.ok(a && b, "other unknown words remain");
      const dropped = vscode.commands.executeCommand("vern.words.addRoot", a, [a, b]);
      await sleep(1000);
      await chooseNoun();
      await sleep(1500);
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      assert.strictEqual(await dropped, undefined);
      assert.deepStrictEqual(stems(), [...words].sort());

      // Escape at the optional gloss prompt cancels Add Root and writes nothing (#571).
      const glossCancelled = vscode.commands.executeCommand("vern.words.addRoot", a, [a]);
      await sleep(1000);
      await chooseNoun();
      await sleep(1000);
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      assert.strictEqual(await glossCancelled, undefined);
      assert.deepStrictEqual(stems(), [...words].sort());

      // One selected word takes Add Root's own path, with a row as the Words view made it (its project is the cached copy).
      const single = vscode.commands.executeCommand("vern.words.addRoot", a, [a]);
      await sleep(1000);
      await chooseNoun();
      await sleep(1000);
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      await single;
      assert.deepStrictEqual(stems(), [...words, a.row.word].sort());
      // PanGloss was asked, so the word leaves Unknown; saying the same stem again writes nothing more.
      await until(
        () => api.wordsView().status === "done" && nodeOf(a.row.word) === undefined,
        "the single word to leave Unknown",
        120_000,
      );
      const twice = vscode.commands.executeCommand("vern.words.addRoot", a, [a]);
      await sleep(1000);
      await chooseNoun();
      await sleep(1000);
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      await twice;
      assert.deepStrictEqual(stems(), [...words, a.row.word].sort());

      // Undo helper removes only the batch's exact entry ids and leaves the single word intact (#572).
      const undone = removeRootsById(
        { workspaceDir: m.workspace, lang: "ta", grammarName: "tam", glossLanguage: "en" },
        outcome?.addedIds ?? [],
      );
      assert.strictEqual(undone.ok, true);
      if (undone.ok) assert.strictEqual(undone.value.removed.length, words.length);
      assert.deepStrictEqual(stems(), [a.row.word]);
    } finally {
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      rmSync(dir, { recursive: true, force: true });
      if (before) writeFileSync(rootsFile, before);
      else rmSync(rootsFile, { force: true });
      await vscode.commands.executeCommand("vscode.moveViews", {
        viewIds: stepAside,
        destinationId: "workbench.view.extension.vern",
      });
    }
  });

  test("Ignore Word and This word is fine on several words of Unknown: checklist, Escape cancels, and they leave Unknown (vern#570)", async function () {
    this.timeout(900_000);
    const ignoreWords = ["கொப்பிப", "தொப்பிப"];
    const fineWords = ["மொப்பிப", "நொப்பிப"];
    const allWords = [...ignoreWords, ...fineWords];
    const dir = join(m.workspace, "bulk-570");
    const listsFile = join(m.workspace, ".pangloss", "word-lists.ta.toml");
    const before = existsSync(listsFile) ? readFileSync(listsFile) : undefined;
    const readLists = () => {
      if (!existsSync(listsFile)) return { accepted: [] as string[], ignored: [] as string[] };
      const parsed = parseWordListsToml(readFileSync(listsFile, "utf8"));
      return {
        accepted: parsed.accepted.map((w) => w.normalize("NFC")),
        ignored: parsed.ignored.map((w) => w.normalize("NFC")),
      };
    };
    const unknown = () =>
      api
        .wordsView()
        .languages.flatMap((l) =>
          l.groups
            .filter((g) => g.key === "unknown")
            .flatMap((g) =>
              g.words.map((row) => ({ kind: "word", project: l.project, group: g.key, row })),
            ),
        );
    const nodeOf = (word: string) => unknown().find((n) => n.row.word === word);
    const cdpPort = Number(process.env.VERN_INTEGRATION_CDP_PORT ?? 0);
    let wb: Workbench | undefined;
    const waitQuickPick = async (titlePart: string) => {
      if (!wb) {
        await sleep(1500);
        return;
      }
      const end = Date.now() + 15_000;
      while (Date.now() < end) {
        if (
          (await wb.visible(".quick-input-widget")) &&
          (await wb.texts(".quick-input-widget .quick-input-title")).some((t) =>
            t.includes(titlePart),
          )
        )
          return;
        await sleep(100);
      }
      assert.fail(`QuickPick "${titlePart}" did not open within 15000ms`);
    };
    try {
      wb = cdpPort ? await Workbench.connect(cdpPort) : undefined;
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "new-words.txt"),
        allWords.map((w, i) => `${w} `.repeat(350 - i)).join("\n"),
      );
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("vern.words.refresh");
      await until(
        () => api.wordsScans().settled && allWords.every((w) => nodeOf(w) !== undefined),
        "the new words to be listed under Unknown",
        300_000,
      );
      const beforeLists = readLists();

      const ignRows = ignoreWords.map((w) => nodeOf(w));
      assert.ok(ignRows[0] && ignRows[1]);
      // Capture the light checklist, then Escape writes nothing.
      const cancelled = vscode.commands.executeCommand(
        "vern.words.ignoreWord",
        ignRows[0],
        ignRows,
      );
      await waitQuickPick("Vern: ignore 2 words");
      await takeScreenshot("words-decide-checklist-light", { theme: "light", settleMs: 1500 });
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      assert.strictEqual(await cancelled, undefined);
      assert.deepStrictEqual(readLists(), beforeLists);

      // Reopen, capture the dark checklist, and accept to ignore both words in one write.
      const ignoring = vscode.commands.executeCommand<{
        written: number;
        total: number;
        failed: string[];
      }>("vern.words.ignoreWord", ignRows[0], ignRows);
      await waitQuickPick("Vern: ignore 2 words");
      await takeScreenshot("words-decide-checklist-dark", { theme: "dark", settleMs: 1500 });
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      assert.deepStrictEqual(await ignoring, { written: 2, total: 2, failed: [] });
      for (const w of ignoreWords)
        assert.ok(readLists().ignored.includes(w.normalize("NFC")), `${w} is in ignored list`);

      // Accept marks both selected words as fine in one write.
      const fineRows = fineWords.map((w) => nodeOf(w));
      assert.ok(fineRows[0] && fineRows[1]);
      const adding = vscode.commands.executeCommand<{
        written: number;
        total: number;
        failed: string[];
      }>("vern.words.addWord", fineRows[0], fineRows);
      await waitQuickPick("Vern: mark 2 words as fine");
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      assert.deepStrictEqual(await adding, { written: 2, total: 2, failed: [] });
      for (const w of fineWords)
        assert.ok(readLists().accepted.includes(w.normalize("NFC")), `${w} is in accepted list`);

      await until(
        () => api.wordsView().status === "done" && allWords.every((w) => nodeOf(w) === undefined),
        "all four decided words to leave Unknown",
        120_000,
      );
    } finally {
      wb?.close();
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      rmSync(dir, { recursive: true, force: true });
      if (before) writeFileSync(listsFile, before);
      else rmSync(listsFile, { force: true });
    }
  });

  test("Search finds the words built on an Added stem, by an affix and by the stem itself (vern#592)", async function () {
    this.timeout(600_000);
    // A made-up noun stem with its accusative and dative, which no other file holds.
    const stem = "ஞொகி";
    const accusative = `${stem}யை`;
    const words = [stem, accusative, `${stem}க்கு`];
    /** The MSA of the accusative suffix யை in tam.fwdata. */
    const accusativeMsa = "01a139df-93fd-55ba-e4e1-624787ccc0d2";
    const rootsFile = join(m.workspace, ".pangloss", "roots.ta.json");
    const textFile = join(m.workspace, "0-added-stem.txt");
    const before = existsSync(rootsFile) ? readFileSync(rootsFile) : undefined;
    rmSync(rootsFile, { force: true });
    const found = async (query: string) => {
      const state = await vscode.commands.executeCommand<ReturnType<VernApi["searchState"]>>(
        "vern.searchMorphemes",
        { query },
      );
      assert.strictEqual(state?.status, "done", JSON.stringify(state?.error));
      assert.ok(state.outcome, "an outcome");
      return state.outcome.hits.filter((h) => h.answer === "confirmed").map((h) => h.wordform);
    };
    const others = ["vern.words", "vern.rootFinder", "vern.buildWord"];
    try {
      writeFileSync(textFile, `${words.join(" ")}\n`);
      const index = api.getIndex();
      assert.ok(index);
      const noun = classPickerFromIndex(index, "en").find((c) => c.label === "Noun");
      assert.ok(noun?.signature.pos, "the sample has a Noun class");
      await vscode.commands.executeCommand("vern.addRoot", {
        stem,
        gloss: "zzprobe",
        classId: noun.signature.pos.id,
      });
      const reply = await api.searchMorphemes({ query: stem });
      assert.strictEqual(reply.kind, "ok", JSON.stringify(reply));
      const id = reply.outcome.rows.find((r) => r.form === stem)?.entryGuid;
      assert.ok(id, "the picker offers the Added stem");

      const byAffix = await found(`msa:${accusativeMsa}`);
      assert.ok(byAffix.includes(accusative), `the affix search lists ${byAffix.slice(0, 20)}`);

      assert.deepStrictEqual((await found(`entry:${id}`)).sort(), [...words].sort());

      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("vscode.moveViews", {
        viewIds: others,
        destinationId: "workbench.panel.markers",
      });
      await vscode.commands.executeCommand("workbench.action.closePanel");
      await vscode.commands.executeCommand("vern.searchView.focus");
      await takeScreenshot("search-added-stems", { theme: "both", settleMs: 2000 });

      // By word class the stem's words are covered too: PanGloss reads the added stems (vern#707).
      const byClass = await found("root.class:n");
      assert.ok(byClass.includes(accusative));
      await takeScreenshot("search-added-stems-class", { theme: "both", settleMs: 2000 });
      const no = 'section[aria-label="No"]';
      const view = await RichWindow.connect(Number(process.env.VERN_INTEGRATION_CDP_PORT), no);
      try {
        const [said] = await view.labels("editor", no);
        assert.ok(
          said?.includes("No parse of these words uses it, so they are not listed"),
          `the No section says ${said}`,
        );
        await view.reveal(no);
        await takeScreenshot("search-added-stems-class-no", { theme: "both", settleMs: 2000 });
      } finally {
        view.close();
      }

      // In the Analysis panel the stem has a card of its own, which follows the roots file (vern#710, #711).
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("vern.showAnalysis", { word: accusative });
      const rootOf = () => api.lastAnalysis()?.analyses[0]?.morphs[0];
      await until(
        () => api.lastAnalysis()?.word === accusative && rootOf()?.suppliedEntry === id,
        "the analysis of the accusative",
        90_000,
      );
      // The panel opens once the answer is in, so its page may still be loading.
      let opened: RichWindow | undefined;
      for (let i = 0; !opened; i++) {
        opened = await RichWindow.connect(
          Number(process.env.VERN_INTEGRATION_CDP_PORT),
          ".vern-panel table.vern-il",
        ).catch((e: unknown) => {
          if (i >= 150) throw e;
          return undefined;
        });
        if (!opened) await sleep(200);
      }
      const panel = opened;
      try {
        const card = 'section[aria-label="Added stem"]';
        const cardText = async () => (await panel.labels("editor", card))[0] ?? "";
        const cardSays = async (part: string) => {
          for (let i = 0; i < 150 && !(await cardText()).includes(part); i++) await sleep(200);
          assert.ok((await cardText()).includes(part), `the card says ${await cardText()}`);
        };
        await panel.click(await panel.find("editor", ".vern-il-morphemes button", stem));
        for (const part of [stem, "zzprobe", "Noun", ".pangloss/roots.ta.json"])
          await cardSays(part);
        // Writer-friendly Edit and Remove buttons sit beside the linguist JSON button (#714).
        const buttons = await panel.labels("editor", `${card} button`);
        assert.ok(buttons.includes("Edit"), `expected Edit button: ${buttons}`);
        assert.ok(buttons.includes("Remove"), `expected Remove button: ${buttons}`);
        assert.ok(
          buttons.includes("Edit the words added (for linguists)"),
          `expected linguist edit button: ${buttons}`,
        );
        await takeScreenshot("added-stem-card", { theme: "both", settleMs: 2000 });

        // The hover over a word built on an Added stem marks it, and leaves dictionary words unmarked (vern#715).
        const textDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(textFile));
        const textEditor = await vscode.window.showTextDocument(textDoc, vscode.ViewColumn.One);
        const atAdded = new vscode.Position(0, stem.length + 2);
        textEditor.selection = new vscode.Selection(atAdded, atAdded);
        const addedHover = hoverText(
          await vscode.commands.executeCommand<vscode.Hover[]>(
            "vscode.executeHoverProvider",
            textDoc.uri,
            atAdded,
          ),
        );
        assert.ok(addedHover.includes(stem), `the hover names ${stem}: ${addedHover}`);
        assert.match(addedHover, /\(added\)/, "the hover marks the Added stem in plain text");
        assert.match(addedHover, /title="Added stem"/, "the hover titles the Added stem cell");
        await vscode.commands.executeCommand("editor.action.showHover");
        await takeScreenshot("added-stem-hover", { theme: "both", settleMs: 2000, drawMs: 2000 });
        await vscode.commands.executeCommand("workbench.action.closeActiveEditor");

        const plantedNormal = m.planted.find((p) => p.word === "சென்றான்");
        assert.ok(plantedNormal, "the fixture has சென்றான்");
        const normalDoc = await vscode.workspace.openTextDocument(file(plantedNormal.file));
        const normalHover = hoverText(
          await vscode.commands.executeCommand<vscode.Hover[]>(
            "vscode.executeHoverProvider",
            normalDoc.uri,
            new vscode.Position(plantedNormal.line, plantedNormal.column + 2),
          ),
        );
        assert.match(normalHover, /parsed \(\d+\)/, "the normal word parses in hover");
        assert.match(normalHover, /செல்/, "the normal word shows its root");
        assert.doesNotMatch(
          normalHover,
          /\(added\)|Added stem/,
          "a normal dictionary word is not marked as added",
        );

        // The stem is made to override மரம் and given another meaning, by hand in the file, the panel open.
        const official = [...index.entryIds()].find((e) =>
          Object.values(index.entry(e)?.headword ?? {}).includes("மரம்"),
        );
        assert.ok(official, "the sample has the entry மரம்");
        const written = JSON.parse(readFileSync(rootsFile, "utf8"));
        written.entries[0].gloss = "zzchanged";
        // PanGloss takes an override only under the entry's own 128-bit identity.
        const overriding = `pgl_${Buffer.from(official.replaceAll("-", ""), "hex").toString("base64url")}`;
        written.entries[0].id = overriding;
        written.entries[0].authority = {
          suppliedOverride: { officialEntryId: official, note: null },
        };
        writeFileSync(rootsFile, JSON.stringify(written, null, 2));
        await until(
          () => rootOf()?.gloss === "zzchanged" && rootOf()?.entryId === official,
          "the panel to take the edited, overriding stem",
          90_000,
        );
        await cardSays("zzchanged");
        await cardSays("Used instead of the FieldWorks entry மரம்.");
        const [, entries] = await panel.labels(
          "editor",
          ".vern-il-entries th, .vern-il-entries td",
        );
        assert.strictEqual(entries, stem, "the Lex. Entries row has the stem, not மரம் (vern#711)");
        const overrideHover = hoverText(
          await vscode.commands.executeCommand<vscode.Hover[]>(
            "vscode.executeHoverProvider",
            textDoc.uri,
            atAdded,
          ),
        );
        assert.match(overrideHover, /\(added\)/, "the override hover marks the Added stem");
        assert.match(
          overrideHover,
          /title="Added stem \(replaces மரம்\)"/,
          "the override hover names the entry it replaces",
        );
        await takeScreenshot("added-stem-override", { theme: "both", settleMs: 2000 });

        // Removed: the word no longer parses, and no card is left of a stem that is gone.
        rmSync(rootsFile);
        await until(
          () => api.lastAnalysis()?.word === accusative && !rootOf()?.suppliedEntry,
          "the panel to drop the removed stem",
          90_000,
        );
        for (let i = 0; i < 150 && (await cardText()) !== ""; i++) await sleep(200);
        assert.strictEqual(await cardText(), "");
      } finally {
        panel.close();
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    } finally {
      rmSync(textFile, { force: true });
      if (before) writeFileSync(rootsFile, before);
      else rmSync(rootsFile, { force: true });
      await vscode.commands.executeCommand("vscode.moveViews", {
        viewIds: others,
        destinationId: "workbench.view.extension.vern",
      });
    }
  });

  test("a list of 200 KB is spell checked to its last item, and again where you type in the middle of it (#616)", async () => {
    const dir = join(m.workspace, "long-list");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "list.md");
    const typo = m.wordList.misspelling;
    const [first] = m.story.lines as [string, ...string[]];
    const item = `- ${first}\n`;
    // Over the 128 KB a list that is one part may be: it has to be read in pieces to be checked at all.
    const items = Math.ceil((200 * 1024) / item.length);
    writeFileSync(path, `${item.repeat(items)}- ${typo}\n`);
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path));
    const editor = await vscode.window.showTextDocument(doc);
    const found = () => api.spellFindings(doc.uri);
    await timed("spell", "a list of 200 KB", async () => {
      await until(
        () => found().length > 0 && api.spellStatusText() === "$(check) Spell: on",
        "the last item found and the check over",
        120_000,
      );
    });
    assert.deepStrictEqual(
      found().map((f) => [f.word, doc.positionAt(f.start).line]),
      [[typo, items]],
      "only the misspelling in the last item",
    );
    const line = items >> 1;
    const at = doc.lineAt(line).range.end;
    await editor.edit((e) => e.insert(at, ` ${typo} `));
    await timed("spell", "after typing in the middle of a list of 200 KB", async () => {
      await until(() => found().length === 2, "the typed misspelling marked", 30_000);
    });
    assert.deepStrictEqual(
      found()
        .map((f) => doc.positionAt(f.start).line)
        .sort((a, b) => a - b),
      [line, items],
    );
    assert.ok(
      !vscode.languages.getDiagnostics(doc.uri).some((d) => d.message.includes("too long")),
      "no part of the list is left unchecked",
    );
    editor.revealRange(new vscode.Range(at, at), vscode.TextEditorRevealType.InCenter);
    await takeScreenshot("spell-long-list", { theme: "both", settleMs: 2000 });
    await vscode.commands.executeCommand("workbench.action.files.revert");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");

    // A quote cannot be read in pieces: over 128 KB it is checked only when asked, and stays so while edited (#629).
    const quoted = `> ${first}\n`;
    const quotes = Math.ceil((140 * 1024) / quoted.length);
    const quotePath = join(dir, "quote.md");
    writeFileSync(quotePath, `${quoted.repeat(quotes)}> ${typo}\n`);
    const quote = await vscode.workspace.openTextDocument(vscode.Uri.file(quotePath));
    const quoteEditor = await vscode.window.showTextDocument(quote);
    const tooLong = () =>
      vscode.languages.getDiagnostics(quote.uri).filter((d) => d.message.includes("too long"));
    await until(() => tooLong().length === 1, "the quote said to be too long", 60_000);
    const [notice] = tooLong() as [vscode.Diagnostic];
    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
      "vscode.executeCodeActionProvider",
      quote.uri,
      notice.range,
    );
    const anyway = actions.find((a) => a.title === "Check anyway")?.command;
    assert.ok(anyway, "Check anyway is offered");
    await vscode.commands.executeCommand(anyway.command, ...(anyway.arguments ?? []));
    await until(() => api.spellFindings(quote.uri).length === 1, "the quote checked", 60_000);
    await quoteEditor.edit((e) => e.insert(quote.lineAt(quotes >> 1).range.end, ` ${typo}`));
    await until(
      () => api.spellFindings(quote.uri).length === 2,
      "both misspellings marked after typing inside the quote",
      60_000,
    );
    assert.strictEqual(tooLong().length, 0, "the choice is remembered");
    const typed = quote.lineAt(quotes >> 1).range.end;
    quoteEditor.revealRange(new vscode.Range(typed, typed), vscode.TextEditorRevealType.InCenter);
    await takeScreenshot("spell-check-anyway", { theme: "light", settleMs: 2000 });
    // And back again, from anywhere in the part (#671). At the line's start, where no word's own fixes join the menu.
    const inPart = new vscode.Position(quotes >> 1, 0);
    quoteEditor.selection = new vscode.Selection(inPart, inPart);
    await vscode.commands.executeCommand("editor.action.quickFix");
    await takeScreenshot("spell-check-stop", { theme: "light", settleMs: 2000 });
    await vscode.commands.executeCommand("hideCodeActionWidget");
    const inside = await vscode.commands.executeCommand<vscode.CodeAction[]>(
      "vscode.executeCodeActionProvider",
      quote.uri,
      new vscode.Range(inPart, inPart),
    );
    const stop = inside.find((a) => a.title === "Stop checking this part")?.command;
    assert.ok(stop, "Stop checking this part is offered");
    await vscode.commands.executeCommand(stop.command, ...(stop.arguments ?? []));
    await until(
      () => tooLong().length === 1 && api.spellFindings(quote.uri).length === 0,
      "the underlines gone and the quote said to be too long again",
      60_000,
    );
    await vscode.commands.executeCommand("workbench.action.files.revert");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    rmSync(dir, { recursive: true, force: true });
  });

  // Last on purpose (vern#621): VS Code holds a document for minutes after its editor closes, and the Words view and
  // the Root finder read every open document. Any later test would read both lists again.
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
    await sleep(1000);
    await vscode.commands.executeCommand("editor.action.showHover");
    await takeScreenshot("spell-56k-last-line", { theme: "both", settleMs: 3500, drawMs: 3500 });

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

  test("analysis list reports words skipped for having no language in a *.fw.md file (#680)", async () => {
    assert.ok(manifest, "manifest is loaded");
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed");
    const api = await ext.activate();
    const file = join(manifest.workspace, "skipped-no-lang-680.fw.md");
    const mixedLine = "Plain English note [சென்றான்]{.v}";
    const untaggedOnly = "Plain English note";
    const content = `---\nfwmd: 1\nvernacular: "ta"\n---\n\n${mixedLine}\n`;
    writeFileSync(file, content, "utf8");
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      const editor = await vscode.window.showTextDocument(doc);
      const from = content.indexOf(mixedLine);
      editor.selection = new vscode.Selection(
        doc.positionAt(from),
        doc.positionAt(from + mixedLine.length),
      );
      await vscode.commands.executeCommand("vern.showAnalysis");
      await until(
        () =>
          api.lastSelection()?.skippedNoLanguage === 3 &&
          api.lastSelection()?.items.some((i) => i.word === "சென்றான்") === true,
        "the selection list with skippedNoLanguage === 3",
        60_000,
      );
      assert.strictEqual(api.lastSelection()?.skippedNoLanguage, 3);
      assert.deepStrictEqual(
        api.lastSelection()?.items.map((i) => i.word),
        ["சென்றான்"],
      );
      await takeScreenshot("analysis-skipped-no-lang-light", { theme: "light", settleMs: 1500 });
      await takeScreenshot("analysis-skipped-no-lang-dark", { theme: "dark", settleMs: 1500 });

      // Selecting only untagged words runs cleanly without throwing or clearing the prior selection list
      // (the exact information toast wording is verified by analysis-skipped.test.ts).
      const uFrom = content.indexOf(untaggedOnly);
      editor.selection = new vscode.Selection(
        doc.positionAt(uFrom),
        doc.positionAt(uFrom + untaggedOnly.length),
      );
      await vscode.commands.executeCommand("vern.showAnalysis");
      assert.deepStrictEqual(
        api.lastSelection()?.items.map((i) => i.word),
        ["சென்றான்"],
      );
    } finally {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      rmSync(file, { force: true });
    }
  });
});

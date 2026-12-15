import * as assert from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { LIVE_GUIDE_VIEW_TYPE } from "../../src/shown-documents.ts";
import { ensureTamSample } from "../fixtures/tam-sample.ts";
import { setSetting } from "./settings.ts";
import {
  guideWithMisalignedExamples,
  guideWithMisspelledWords,
} from "./shown-guide.ts";

// A document shown only in a custom editor (no text editor) counts as shown. The custom editor is
// the real live Guide editor (features/fwmd-editor.ts). The Guides are generated, as long
// as the tam Guide (1,647 lines); the spell test runs only in the `live` job (the pinned PanGloss on the MIT witness).
const bin = process.env.PANGLOSS_BIN;
const witness = process.env.VERN_TEST_FWDATA;
// Pictures for docs/walkthroughs/problems-in-any-tab.md: set by hand under xvfb (`import` shoots the X screen).
const shots = process.env.VERN_SHOWN_SHOTS;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(
  cond: () => boolean,
  what: string,
  ms = 10_000,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond() && Date.now() < deadline) await sleep(50);
  assert.ok(cond(), `timed out waiting for ${what}`);
}

const customTab = (uri: vscode.Uri) =>
  vscode.window.tabGroups.all
    .flatMap((g) => g.tabs)
    .find(
      (t) =>
        t.input instanceof vscode.TabInputCustom &&
        t.input.uri.toString() === uri.toString(),
    );

const textEditorsOf = (uri: vscode.Uri) =>
  vscode.window.visibleTextEditors.filter(
    (e) => e.document.uri.toString() === uri.toString(),
  );

/** Opens a Guide working copy in the live Guide editor only, and waits until nothing else shows it. */
async function openInCustomEditor(text: string): Promise<vscode.Uri> {
  const file = join(
    mkdtempSync(join(tmpdir(), "vern-shown-")),
    "example.fw.md",
  );
  writeFileSync(file, text);
  const uri = vscode.Uri.file(file);
  await vscode.commands.executeCommand(
    "vscode.openWith",
    uri,
    LIVE_GUIDE_VIEW_TYPE,
  );
  await until(() => customTab(uri) !== undefined, "the custom editor tab");
  assert.deepStrictEqual(
    textEditorsOf(uri),
    [],
    "no text editor shows the document",
  );
  return uri;
}

/** Opens (or brings forward) the document in the custom editor. */
async function showInCustomEditor(uri: vscode.Uri): Promise<void> {
  await vscode.commands.executeCommand(
    "vscode.openWith",
    uri,
    LIVE_GUIDE_VIEW_TYPE,
  );
  await until(
    () => customTab(uri)?.isActive === true,
    "the custom editor tab to be active",
  );
}

/** Opens another document in the same group, so the custom editor tab is behind it. */
async function coverWithTextEditor(): Promise<void> {
  const file = join(mkdtempSync(join(tmpdir(), "vern-cover-")), "cover.txt");
  writeFileSync(file, "nothing to check here\n");
  await vscode.window.showTextDocument(vscode.Uri.file(file), {
    viewColumn: vscode.ViewColumn.One,
    preview: false,
  });
}

/** The spell findings once they have stopped changing for `quietMs` (a whole-document check has no end signal). */
async function settledFindings(
  api: VernApi,
  uri: vscode.Uri,
  quietMs = 4000,
  ms = 90_000,
) {
  const deadline = Date.now() + ms;
  let last = -1;
  let since = Date.now();
  while (Date.now() < deadline) {
    const n = api.spellFindings(uri).length;
    if (n !== last) {
      last = n;
      since = Date.now();
    } else if (n > 0 && Date.now() - since >= quietMs)
      return api.spellFindings(uri);
    await sleep(250);
  }
  return assert.fail(
    `spell findings never settled (last count ${last}); status ${api.statusText()}\n${api.outputTrace().slice(-15).join("\n")}`,
  );
}

const vernProblems = (uri: vscode.Uri) =>
  vscode.languages
    .getDiagnostics(uri)
    .filter((d) => d.source?.startsWith("vern"));

suite("vern shown documents", () => {
  test("a 1,600-line Guide in a custom editor gets its Guide-check Problems, and they stop when its tab closes", async function () {
    this.timeout(60_000);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    await ext.activate();
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    const guide = guideWithMisalignedExamples(110, 5);
    assert.ok(
      guide.lines >= 1600,
      `a real-sized Guide, got ${guide.lines} lines`,
    );
    assert.strictEqual(guide.planted.length, 22);
    const uri = await openInCustomEditor(guide.text);

    const started = Date.now();
    const misaligned = () =>
      vernProblems(uri).filter(
        (d) => d.code === "guide.interlinear-misaligned",
      );
    await until(() => misaligned().length > 0, "interlinear problems", 30_000);
    // The checks run once on the whole document: every planted example is reported, each on its word line.
    await until(
      () => misaligned().length === guide.planted.length,
      "all 22 problems",
      30_000,
    );
    assert.deepStrictEqual(
      misaligned()
        .map((d) => d.range.start.line)
        .sort((a, b) => a - b),
      guide.planted,
    );
    assert.ok(
      Date.now() - started < 30_000,
      "the problems arrive within the time budget",
    );
    assert.deepStrictEqual(textEditorsOf(uri), [], "still no text editor");

    // A tab behind another tab is not shown: its Problems go, and they come back when the tab comes forward.
    await coverWithTextEditor();
    await until(
      () => vernProblems(uri).length === 0,
      "the problems to clear behind another tab",
    );
    await showInCustomEditor(uri);
    await until(
      () => misaligned().length === guide.planted.length,
      "the problems to return",
    );

    // Typing in the custom-editor document: fixing one example's gloss drops exactly that problem.
    const fixLine = guide.planted[0] as number;
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      uri,
      new vscode.Range(fixLine + 2, 0, fixLine + 2, 200),
      "\\ge-en  AV-read book",
    );
    assert.ok(await vscode.workspace.applyEdit(edit));
    await until(
      () => misaligned().length === guide.planted.length - 1,
      "the fixed example's problem to go",
    );
    assert.deepStrictEqual(
      textEditorsOf(uri),
      [],
      "typing did not open a text editor",
    );

    const tab = customTab(uri);
    assert.ok(tab);
    await vscode.window.tabGroups.close(tab);
    await until(
      () => vernProblems(uri).length === 0,
      "the problems to clear when the tab closes",
    );
  });

  test("a 1,600-line Guide in a custom editor is spell checked whole, and stops when its tab closes, on the witness", async function () {
    if (!bin || !witness) return this.skip();
    this.timeout(180_000);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    await setSetting("pangloss.path", bin);
    await vscode.commands.executeCommand("vern.pickProject", { path: witness });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    // tada is not accepted by the witness grammar (taga and ga are); the words are vernacular spans.
    const guide = guideWithMisspelledWords(103, 4);
    assert.ok(
      guide.lines >= 1600,
      `a real-sized Guide, got ${guide.lines} lines`,
    );
    assert.strictEqual(guide.planted.length, 25);
    const uri = await openInCustomEditor(guide.text);

    await until(
      () => api.spellFindings(uri).length > 0,
      "a first spell finding",
      60_000,
    );
    // Whole-document batches, no visible range to lead: the last planted word, near the end, is found too.
    await until(
      () => api.spellFindings(uri).length === guide.planted.length,
      `all ${guide.planted.length} spell findings`,
      90_000,
    ).catch((e) => {
      const found = api.spellFindings(uri);
      throw new Error(
        `${e.message}: ${found.length} found, lines ${found.map((f) => f.start).slice(0, 40)}`,
      );
    });
    const spell = () =>
      vscode.languages
        .getDiagnostics(uri)
        .filter((d) => d.source === "Vern spell");
    assert.deepStrictEqual(
      spell()
        .map((d) => d.range.start.line)
        .sort((a, b) => a - b),
      guide.planted,
      "a squiggle on each planted word and nowhere else",
    );
    assert.deepStrictEqual(textEditorsOf(uri), [], "still no text editor");

    // Behind another tab the spell findings stay (every open document is checked); only the Guide checks follow tabs.
    await coverWithTextEditor();
    await sleep(1500);
    assert.strictEqual(
      api.spellFindings(uri).length,
      guide.planted.length,
      "findings stay behind a tab",
    );
    await showInCustomEditor(uri);

    // Typing in the custom-editor document: one more misspelled word is found, and the others stay.
    const edit = new vscode.WorkspaceEdit();
    edit.insert(
      uri,
      new vscode.Position(guide.lines - 1, 0),
      "A last line: [tada]{.v}\n",
    );
    assert.ok(await vscode.workspace.applyEdit(edit));
    await until(
      () => api.spellFindings(uri).length === guide.planted.length + 1,
      "the typed word to be found",
      30_000,
    );
    assert.deepStrictEqual(
      textEditorsOf(uri),
      [],
      "typing did not open a text editor",
    );

    const tab = customTab(uri);
    assert.ok(tab);
    await vscode.window.tabGroups.close(tab);
    await until(
      () => api.spellFindings(uri).length === 0,
      "the findings to go when the tab closes",
    );
    await until(
      () => spell().length === 0,
      "the squiggles to go when the tab closes",
    );
  });

  test("a 5 MB Guide in a custom editor is spell checked whole, to the last line, without the host stopping for 250 ms (#264), on the witness", async function () {
    if (!bin || !witness) return this.skip();
    this.timeout(300_000);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    await setSetting("pangloss.path", bin);
    await vscode.commands.executeCommand("vern.pickProject", { path: witness });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    // 10,400 sections is about 5 MB and 166,000 lines; every fourth has the word the witness grammar rejects, the last included.
    const guide = guideWithMisspelledWords(10_400, 4);
    assert.ok(
      guide.text.length >= 4_500_000,
      `a 5 MB Guide, got ${guide.text.length} bytes`,
    );
    // The test runs in the extension host: a timer that fires late is the host being blocked.
    // A CPU profile of the host while the Guide opens, so a gap can be put on a function.
    const inspector = await import("node:inspector");
    const prof = new inspector.Session();
    prof.connect();
    const post = <T>(m: string, p?: object) =>
      new Promise<T>((res, rej) =>
        prof.post(m, p, (e, r) => (e ? rej(e) : res(r as T))),
      );
    await post("Profiler.enable");
    await post("Profiler.start");
    let beat = performance.now();
    let worstGap = 0;
    // The longest gap's window on the test's clock, to read its frames off the profile afterwards.
    let worstFrom = 0;
    let worstTo = 0;
    const gaps: string[] = [];
    const t0 = performance.now();
    const heart = setInterval(() => {
      const now = performance.now();
      const gap = now - beat - 50;
      if (gap > 150)
        gaps.push(`${Math.round(gap)}ms at ${Math.round((now - t0) / 1000)}s`);
      if (gap > worstGap) {
        worstFrom = beat;
        worstTo = now;
      }
      worstGap = Math.max(worstGap, gap);
      beat = now;
    }, 50);
    let uri: vscode.Uri;
    try {
      uri = await openInCustomEditor(guide.text);
      const lastWord = guide.text.lastIndexOf("[tada]{.v}") + 1;
      // Squiggles follow the view (#283), so the last line is proved by the finding the whole-document check made there.
      await until(
        () => api.spellFindings(uri).some((f) => f.start >= lastWord),
        "a spell finding on the last planted line",
        240_000,
      ).catch((e) => {
        const found = api.spellFindings(uri);
        throw new Error(
          `${e.message}: ${found.length} findings, last at ${Math.max(-1, ...found.map((f) => f.start))} of ${lastWord}`,
        );
      });
    } finally {
      clearInterval(heart);
    }
    await reportLongestGap(post, t0, worstFrom, worstTo, worstGap, gaps);
    prof.disconnect();
    console.log(
      `METRIC spell-5mb ${JSON.stringify({ bytes: guide.text.length, hostBlockedMs: Math.round(worstGap) })}`,
    );
    assert.ok(
      worstGap < 250,
      `the extension host was blocked ${Math.round(worstGap)} ms`,
    );
    assert.ok(api.spellFindings(uri).length > 0);
  });

  test("the tam Guide in a custom editor is spell checked as it is in a text editor, on the tam sample", async function () {
    if (!bin) return this.skip();
    this.timeout(480_000);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    // The public tam sample (vern-sample.pin.json, sha256 checked) and its 1,647-line Guide.
    const installed = await ensureTamSample(
      mkdtempSync(join(tmpdir(), "vern-tam-sample-")),
    );
    await setSetting("pangloss.path", bin);
    await vscode.commands.executeCommand("vern.pickProject", {
      path: join(installed.dir, "project", "tam.fwdata"),
    });
    // The sample's Guide is an export of 30 records, each with its own front matter. A working copy has one: keep the
    // bodies and declare the languages once, as a working copy does.
    const exported = readFileSync(
      join(installed.dir, "guide", "guide-tam.fwmd"),
      "utf8",
    );
    assert.ok(
      exported.split("\n").length >= 1640,
      "the real 1,647-line tam Guide",
    );
    const original = `---\nfwmd: 1\nanalysis: "en"\nvernacular: "ta"\n---\n\n${exported.replace(/^---\nfwmd: 1\n[\s\S]*?\n---\n/gm, "")}`;
    // Every word the Guide's own examples use is one the grammar accepts, so plant 40 Tamil non-words, half near the
    // top and half at the end (the grammar rejects all four: PanGloss `check` says misspelled).
    const nonWords = ["ககககக", "ழழழழழ", "தததத", "கடகடகட"];
    const planted = Array.from(
      { length: 40 },
      (_, i) => `[${nonWords[i % 4]}]{.v}`,
    );
    const front = original.indexOf("\n---\n", 4) + 5;
    const guideText = `${original.slice(0, front)}\n${planted.slice(0, 20).join("\n\n")}\n${original.slice(front)}\n\n${planted.slice(20).join("\n\n")}\n`;
    assert.ok(guideText.split("\n").length >= 1400, "a real-sized Guide");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");

    // Sanity first: a short Guide with one non-word is checked at all (tells a routing problem from a size problem).
    const tiny = vscode.Uri.file(
      join(mkdtempSync(join(tmpdir(), "vern-tam-tiny-")), "tiny.fw.md"),
    );
    writeFileSync(
      tiny.fsPath,
      '---\nfwmd: 1\nanalysis: "en"\nvernacular: "ta"\n---\n\nA word: [ககககக]{.v}\n',
    );
    await vscode.window.showTextDocument(tiny, { preview: false });
    await until(
      () => api.spellFindings(tiny).length === 1,
      "a finding in a short tam Guide",
      60_000,
    );
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");

    // The same text in two working copies: once in a text editor, once only in the custom editor.
    const asText = vscode.Uri.file(
      join(mkdtempSync(join(tmpdir(), "vern-tam-guide-")), "as-text.fw.md"),
    );
    writeFileSync(asText.fsPath, guideText);
    await vscode.window.showTextDocument(asText, { preview: false });
    const textFindings = await settledFindings(api, asText);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");

    const uri = await openInCustomEditor(guideText);
    const customFindings = await settledFindings(api, uri);
    assert.deepStrictEqual(textEditorsOf(uri), [], "still no text editor");
    assert.strictEqual(
      customFindings.length,
      textFindings.length,
      "the custom editor gets the findings a text editor gets",
    );
    assert.deepStrictEqual(
      customFindings.map((f) => f.word),
      textFindings.map((f) => f.word),
    );
    // Read whole, not only the lines a viewport would lead with: all 40 planted words, at the end, are found.
    assert.strictEqual(
      customFindings.filter((f) => nonWords.includes(f.word)).length,
      40,
    );

    const tab = customTab(uri);
    assert.ok(tab);
    await vscode.window.tabGroups.close(tab);
    await until(
      () => api.spellFindings(uri).length === 0,
      "the findings to go when the tab closes",
    );
  });

  test("pictures of the Problems panel for a document shown only in a custom editor", async function () {
    if (!shots) return this.skip();
    this.timeout(240_000);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    const cfg = vscode.workspace.getConfiguration();
    const g = vscode.ConfigurationTarget.Global;
    if (bin && witness) {
      await setSetting("pangloss.path", bin);
      await vscode.commands.executeCommand("vern.pickProject", {
        path: witness,
      });
    }
    for (const [key, value] of Object.entries({
      "workbench.startupEditor": "none",
      "editor.minimap.enabled": false,
      "workbench.tips.enabled": false,
      "workbench.secondarySideBar.defaultVisibility": "hidden",
      "workbench.layoutControl.enabled": false,
    }))
      await cfg.update(key, value, g);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
    await vscode.commands.executeCommand("workbench.action.closeSidebar");

    // A short Guide: one misaligned example and one word the grammar rejects, so the panel is readable.
    const text =
      '---\nfwmd: 1\nanalysis: "fr"\nvernacular: "en"\n---\n\n# Prefixes\n\n## GA-1 The prefix\n\nThe form [taga]{.v} is a word, and so is [ga]{.v}. A person wrote [tada]{.v} here.\n\n```{.gloss}\n\\tx-en  taga ga\n\\mb-en  taga ga\n\\ge-fr   PFX-root\n```\n';
    const uri = await openInCustomEditor(text);
    if (bin && witness)
      await until(
        () => api.spellFindings(uri).length > 0,
        "a spell finding",
        60_000,
      );
    await sleep(6000);
    mkdirSync(shots, { recursive: true });
    for (const [theme, name] of [
      ["Default Light Modern", "light"],
      ["Default Dark Modern", "dark"],
    ] as const) {
      await cfg.update("workbench.colorTheme", theme, g);
      await vscode.commands.executeCommand(
        "workbench.panel.markers.view.focus",
      );
      await sleep(3000);
      await vscode.commands.executeCommand("notifications.clearAll");
      execFileSync("import", [
        "-window",
        "root",
        join(shots, `${process.env.VERN_SHOWN_PHASE ?? "after"}-${name}.png`),
      ]);
    }
    await vscode.commands.executeCommand("workbench.action.closePanel");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });
});

/** Stops the host CPU profile and logs the busiest frames inside the longest heartbeat gap (the profile starts at t0 on the test's clock). */
async function reportLongestGap(
  post: <T>(m: string, p?: object) => Promise<T>,
  t0: number,
  from: number,
  to: number,
  gapMs: number,
  gaps: string[],
): Promise<void> {
  const { profile } = await post<{
    profile: {
      nodes: {
        id: number;
        callFrame: { functionName: string; url: string; lineNumber: number };
      }[];
      samples: number[];
      timeDeltas: number[];
    };
  }>("Profiler.stop");
  const name = new Map(
    profile.nodes.map((n) => [
      n.id,
      `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url.split("/").slice(-2).join("/")}:${n.callFrame.lineNumber}`,
    ]),
  );
  const inGap = new Map<string, number>();
  let at = 0;
  for (const [i, id] of profile.samples.entries()) {
    const d = profile.timeDeltas[i] ?? 0;
    at += d;
    const ms = t0 + at / 1000;
    if (ms >= from && ms <= to)
      inGap.set(name.get(id) ?? "?", (inGap.get(name.get(id) ?? "?") ?? 0) + d);
  }
  const top = [...inGap].sort((a, b) => b[1] - a[1]).slice(0, 12);
  console.log(
    `HOSTGAP ${JSON.stringify({ gapMs: Math.round(gapMs), gaps, top: top.map(([k, us]) => `${Math.round(us / 1000)}ms ${k}`) })}`,
  );
}

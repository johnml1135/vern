// Numbers and screenshots for the assessment. Usage: node measure.mjs <guide-tam.fw.md> <out-dir>
// Everything runs in headless Chromium against the real webview bundle and the simulated host: the extension
// host's own latency (applyEdit round trips) is a knob (`applyDelayMs`), not a measurement.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, loadavg } from "node:os";
import { join } from "node:path";
import { launch, open, serve, TAMIL } from "./lib.mjs";

const [tamFile, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const tam = readFileSync(tamFile, "utf8");
const lines = tam.split("\n");
const lineOf = (re) => lines.findIndex((l) => re.test(l)) + 1;
const mixed = readFileSync(
  new URL("../../fwmd/test/guides/mixed-scripts.fw.md", import.meta.url),
  "utf8",
);
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? 0;
const pct = (a, p) =>
  [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] ?? 0;
const r1 = (n) => Math.round(n * 10) / 10;
const m = {
  when: new Date().toISOString(),
  loadavg: loadavg().map((x) => r1(x)),
  doc: { lines: lines.length, chars: tam.length },
};

const { server, url } = await serve();
const browser = await launch();
m.chromium = browser.version();

async function scrollToLine(page, n) {
  for (let i = 0; i < 4; i++) {
    await page.evaluate((n) => {
      const v = window.__fwmd.view;
      v.scrollDOM.scrollTop = v.lineBlockAt(v.state.doc.line(n).from).top - 20;
    }, n);
    await page.waitForTimeout(150);
  }
}
/** Scrolls until a widget of this class is laid out, then centres it. */
async function showWidget(page, cls, approxLine) {
  await scrollToLine(page, approxLine);
  for (let i = 0; i < 8; i++) {
    const found = await page.evaluate((cls) => {
      const el = document.querySelector(cls);
      if (el) el.scrollIntoView({ block: "center" });
      return Boolean(el);
    }, cls);
    if (found) break;
    await page.evaluate(() => {
      window.__fwmd.view.scrollDOM.scrollTop += 300;
    });
    await page.waitForTimeout(150);
  }
  await page.waitForTimeout(200);
}
const caretTo = (page, n, col = 0) =>
  page.evaluate(
    ([n, col]) => {
      const v = window.__fwmd.view;
      v.focus();
      const l = v.state.doc.line(n);
      v.dispatch({ selection: { anchor: l.from + Math.min(col, l.length) }, scrollIntoView: true });
    },
    [n, col],
  );
const shot = (page, name) => page.screenshot({ path: join(outDir, `${name}.png`) });

try {
  // ---- 1. open time, 5 cold loads ----
  const opens = [];
  for (let i = 0; i < 5; i++) {
    const { page, context } = await open(browser, url, tam);
    const o = await page.evaluate(() => {
      const [a] = performance.getEntriesByName("fwmd:init:start");
      const [b] = performance.getEntriesByName("fwmd:init:end");
      const nav = performance.getEntriesByType("navigation")[0];
      return {
        initMs: b.startTime - a.startTime,
        initAt: a.startTime,
        domContentLoaded: nav.domContentLoadedEventEnd,
        firstDecorationBuildMs: window.__fwmd.stats.lastMs,
        domNodes: document.getElementsByTagName("*").length,
        heapMB: performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null,
        lines: document.querySelectorAll(".cm-line").length,
      };
    });
    opens.push(o);
    await context.close();
  }
  m.open = {
    runs: opens.length,
    initMsMedian: r1(median(opens.map((o) => o.initMs))),
    initMsRange: [
      r1(Math.min(...opens.map((o) => o.initMs))),
      r1(Math.max(...opens.map((o) => o.initMs))),
    ],
    pageReadyAtMedian: r1(median(opens.map((o) => o.initAt + o.initMs))),
    firstDecorationBuildMsMedian: r1(median(opens.map((o) => o.firstDecorationBuildMs))),
    domNodes: opens[0].domNodes,
    renderedLinesAtOpen: opens[0].lines,
    heapMB: opens[0].heapMB && r1(opens[0].heapMB),
  };

  // ---- 2. keystroke and caret-move latency ----
  const { page, context, errors } = await open(browser, url, tam);
  await page.evaluate(() => {
    window.__lat = { dom: [], frame: [] };
    let t0 = 0;
    let waiting = false;
    document.addEventListener(
      "keydown",
      () => {
        t0 = performance.now();
        waiting = true;
      },
      true,
    );
    new MutationObserver(() => {
      if (!waiting) return;
      waiting = false;
      window.__lat.dom.push(performance.now() - t0);
      const start = t0;
      requestAnimationFrame(() => window.__lat.frame.push(performance.now() - start));
    }).observe(document.querySelector(".cm-content"), {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
    });
  });
  async function typeRun(label, line, col, text) {
    await scrollToLine(page, line);
    await caretTo(page, line, col);
    await page.waitForTimeout(200);
    await page.evaluate(() => {
      window.__lat = { dom: [], frame: [] };
      window.__fwmd.stats.rebuilds = 0;
      window.__fwmd.stats.totalMs = 0;
      window.__fwmd.stats.maxMs = 0;
    });
    for (const ch of text) await page.keyboard.type(ch, { delay: 30 });
    await page.waitForTimeout(200);
    const r = await page.evaluate(() => ({ lat: window.__lat, s: { ...window.__fwmd.stats } }));
    m.typing ??= {};
    m.typing[label] = {
      keystrokes: text.length,
      keydownToDomMs: {
        median: r1(median(r.lat.dom)),
        p95: r1(pct(r.lat.dom, 0.95)),
        max: r1(Math.max(...r.lat.dom)),
      },
      keydownToFrameMs: {
        median: r1(median(r.lat.frame)),
        p95: r1(pct(r.lat.frame, 0.95)),
        max: r1(Math.max(...r.lat.frame)),
      },
      decorationRebuilds: r.s.rebuilds,
      decorationMsMedianPerRebuild: r.s.rebuilds ? r1(r.s.totalMs / r.s.rebuilds) : 0,
      decorationMsMax: r1(r.s.maxMs),
    };
  }
  const para = lineOf(/^The grammar is measured|^This Guide records/) + 0;
  const spanLine = lines.findIndex((l, i) => i > 800 && /\]\{\.v\}/.test(l) && l.length < 400) + 1;
  const longLine =
    lines.reduce((best, l, i) => (l.length > (lines[best]?.length ?? 0) ? i : best), 0) + 1;
  await typeRun("paragraph near top (no spans)", para, 10, "abcdefghijklmnopqrstuvwxyzabcd");
  await typeRun(`span-heavy line ${spanLine}`, spanLine, 5, "abcdefghijklmnopqrstuvwxyzabcd");
  await typeRun(
    `longest line ${longLine} (${lines[longLine - 1].length} chars)`,
    longLine,
    40,
    "abcdefghijklmnopqrstuvwxyzabcd",
  );
  // Caret moves: a line at a time through 40 lines.
  await scrollToLine(page, 1000);
  await caretTo(page, 1000);
  await page.evaluate(() => {
    window.__lat = { dom: [], frame: [] };
  });
  for (let i = 0; i < 40; i++) await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(200);
  const mv = await page.evaluate(() => window.__lat);
  m.caretMove = {
    presses: 40,
    keydownToDomMs: {
      median: r1(median(mv.dom)),
      p95: r1(pct(mv.dom, 0.95)),
      max: r1(Math.max(...mv.dom)),
    },
    keydownToFrameMs: { median: r1(median(mv.frame)), p95: r1(pct(mv.frame, 0.95)) },
  };

  // ---- 3. scrolling: long tasks while wheeling through the document ----
  await page.evaluate(() => {
    window.__long = [];
    new PerformanceObserver((l) =>
      window.__long.push(...l.getEntries().map((e) => e.duration)),
    ).observe({ entryTypes: ["longtask"] });
    window.__fwmd.view.scrollDOM.scrollTop = 0;
  });
  await page.mouse.move(400, 400);
  const t0 = Date.now();
  for (let i = 0; i < 60; i++) {
    await page.mouse.wheel(0, 1500);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(300);
  const long = await page.evaluate(() => window.__long);
  m.scroll = {
    wheelSteps: 60,
    seconds: r1((Date.now() - t0) / 1000),
    longTasks: long.length,
    longestTaskMs: r1(Math.max(0, ...long)),
  };

  // ---- 4. screenshots of the four states ----
  await page.evaluate(() => {
    window.__fwmd.view.scrollDOM.scrollTop = 0;
    window.__fwmd.view.contentDOM.blur();
  });
  await page.waitForTimeout(300);
  await shot(page, "01-tam-top-unfocused");
  const ilLine = lineOf(/^::: \{\.interlinear\}/);
  await showWidget(page, ".cm-fw-block-interlinear", ilLine - 6);
  await shot(page, "02-tam-interlinear-widget");
  await caretTo(page, ilLine + 1);
  await page.waitForTimeout(300);
  await scrollToLine(page, ilLine - 6);
  await shot(page, "03-tam-interlinear-caret-inside-raw");
  const fenceLine = lineOf(/^```motif-query/);
  await page.evaluate(() => window.__fwmd.view.contentDOM.blur());
  await showWidget(page, ".cm-fw-block-fence", fenceLine - 8);
  await shot(page, "04-tam-motif-query-widget");
  const tableLine = lineOf(/^\| Rule \|/);
  await showWidget(page, ".cm-fw-block-table", tableLine - 4);
  await shot(page, "05-tam-pipe-table-widget");
  const spans = lineOf(/The ablative is one morpheme, spelled/);
  await scrollToLine(page, spans - 8);
  await caretTo(page, spans, 20);
  await page.waitForTimeout(300);
  await shot(page, "06-tam-caret-line-shows-source");

  // ---- 5. diagnostics, hover and quick fixes ----
  const found = await page.evaluate(() => ({
    fwmd: window.__host.diagnoseFwmd(),
    spell: window.__host.fakeSpell(["இருந்து", "Corpus", "வைத்திருப்பது"]),
  }));
  m.diagnostics = found;
  await scrollToLine(page, 1);
  await page.evaluate(() => {
    window.__fwmd.view.contentDOM.blur();
    document.activeElement?.blur?.();
  });
  await page.waitForTimeout(300);
  const squiggles = await page.evaluate(() => document.querySelectorAll(".cm-lintRange").length);
  m.diagnostics.squigglesRendered = squiggles;
  const target = await page.evaluate(() => {
    const el = document.querySelector(".cm-lintRange");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  if (target) {
    await page.mouse.move(target.x, target.y);
    await page.waitForSelector(".cm-tooltip-lint", { timeout: 3000 }).catch(() => {});
    await shot(page, "07-diagnostic-tooltip");
    const act = await page.$(".cm-diagnosticAction");
    if (act) {
      await act.click();
      await page.waitForSelector(".cm-fw-fixes", { timeout: 3000 }).catch(() => {});
      await shot(page, "08-quick-fix-menu");
      m.diagnostics.quickFixMenuItems = await page.$$eval(".cm-fw-fixes button", (b) =>
        b.map((x) => x.textContent),
      );
      await page.keyboard.press("Escape");
      await page.mouse.click(5, 5);
    }
  }
  // hover analysis on a vernacular word
  await scrollToLine(page, spans - 8);
  await page.mouse.move(2, 2);
  await page.waitForTimeout(300);
  const word = await page.evaluate(() => {
    const el = [...document.querySelectorAll(".cm-fw-v")].find((e) => {
      const r = e.getBoundingClientRect();
      return r.y > 60 && r.y < 700;
    });
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  if (word) {
    await page.mouse.move(word.x - 3, word.y);
    await page.mouse.move(word.x, word.y);
    const got = await page
      .waitForSelector(".cm-fw-hover", { timeout: 4000 })
      .then(() => true)
      .catch(() => false);
    m.hover = { tooltipShown: got };
    await shot(page, "09-hover-analysis");
  }

  // ---- 6. find, reveals raw source inside a widget ----
  await page.mouse.move(2, 2);
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    window.__fwmd.view.focus();
  });
  await page.keyboard.press("Control+f");
  await page.waitForSelector(".cm-search input[name=search]");
  await page.fill(".cm-search input[name=search]", "from that");
  await page.click(".cm-search button[name=next]");
  await page.waitForTimeout(500);
  await shot(page, "10-find-reveals-source-in-interlinear");
  m.find = await page.evaluate(() => {
    const v = window.__fwmd.view;
    const s = v.state.selection.main;
    return { selected: v.state.sliceDoc(s.from, s.to), line: v.state.doc.lineAt(s.from).number };
  });
  await page.keyboard.press("Escape");

  // ---- 7. undo through CodeMirror history, host text follows ----
  await page.evaluate(() => {
    window.__host.edits = 0;
  });
  const before = await page.evaluate(() => window.__host.text);
  await scrollToLine(page, para);
  await caretTo(page, para, 0);
  await page.keyboard.type("UNDOME", { delay: 20 });
  await page.waitForTimeout(300);
  const typed = await page.evaluate(() => window.__host.text);
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(400);
  const undone = await page.evaluate(() => window.__host.text);
  m.undo = {
    hostHadTyped: typed.includes("UNDOMETh"),
    hostAfterUndoEqualsOriginal: undone === before,
    hostEditsApplied: await page.evaluate(() => window.__host.edits),
  };

  m.errors = errors;
  m.jsHeapAfterMB = r1(
    await page.evaluate(() =>
      performance.memory ? performance.memory.usedJSHeapSize / 1048576 : 0,
    ),
  );
  await context.close();

  // ---- 8. concurrent edits with a slow applyEdit ----
  {
    const { page, context } = await open(browser, url, tam, { delay: 30 });
    await scrollToLine(page, para);
    await caretTo(page, para, 0);
    // The text editor beside edits line 3 of the file while 20 characters are typed here.
    const typing = (async () => {
      for (const ch of "0123456789abcdefghij") await page.keyboard.type(ch, { delay: 15 });
    })();
    const outside = (async () => {
      for (let i = 0; i < 5; i++) {
        await page.waitForTimeout(60);
        await page.evaluate(
          (i) =>
            window.__host.externalEdit([
              { start: { line: 2, character: 0 }, end: { line: 2, character: 0 }, text: `#${i}` },
            ]),
          i,
        );
      }
    })();
    await Promise.all([typing, outside]);
    await page.waitForTimeout(800);
    m.concurrent = await page.evaluate(() => {
      const view = window.__fwmd.view;
      return {
        converged: view.state.doc.toString() === window.__host.text,
        resyncs: window.__host.resyncs,
        applyDelayMs: 30,
        hostHasAllTyped: window.__host.text.includes("0123456789abcdefghij"),
      };
    });
    await context.close();
  }

  // ---- 9. IME composition through CDP ----
  {
    const { page, context } = await open(browser, url, tam);
    const cdp = await context.newCDPSession(page);
    await scrollToLine(page, para);
    await caretTo(page, para, 0);
    await page.waitForTimeout(200);
    const before = await page
      .evaluate(() => window.__fwmd.view.state.doc.line(arguments[0] ?? 1).text.length)
      .catch(() => 0);
    await cdp.send("Input.imeSetComposition", { text: "க", selectionStart: 1, selectionEnd: 1 });
    await cdp.send("Input.imeSetComposition", { text: "கா", selectionStart: 2, selectionEnd: 2 });
    const during = await page.evaluate(() => ({
      composing: window.__fwmd.view.composing,
      head: window.__fwmd.view.state.sliceDoc(0, 0),
    }));
    await cdp.send("Input.insertText", { text: "கா" });
    await page.waitForTimeout(400);
    const after = await page.evaluate(
      (n) => ({
        hostHasText: window.__host.text.split("\n")[n - 1].startsWith("கா"),
        viewHasText: window.__fwmd.view.state.doc.line(n).text.startsWith("கா"),
      }),
      para,
    );
    m.ime = {
      composingWasTrue: during.composing,
      ...after,
      note: "CDP Input.imeSetComposition + insertText; a platform IME (Windows/macOS) is not exercised",
    };
    await context.close();
  }

  // ---- 10. RTL and mixed scripts ----
  {
    const cfg = {
      ...TAMIL,
      vernacular: "qaa",
      writingSystems: {
        qaa: { lang: "qaa", dir: "ltr", font: "Noto Sans Tamil" },
        ar: { lang: "ar", dir: "rtl", font: "Scheherazade New" },
        en: { lang: "en", dir: "ltr", font: "" },
      },
    };
    const { page, context } = await open(browser, url, mixed, { config: cfg, height: 600 });
    await page.waitForTimeout(400);
    await page.evaluate(() => window.__fwmd.view.contentDOM.blur());
    await shot(page, "11-mixed-scripts-rtl-unfocused");
    const dirs = await page.evaluate(() =>
      [...document.querySelectorAll(".cm-fw-span")].map((e) => ({
        text: e.textContent?.slice(0, 12),
        dir: e.getAttribute("dir"),
        lang: e.getAttribute("lang"),
        font: getComputedStyle(e).fontFamily.slice(0, 40),
      })),
    );
    m.rtl = { spans: dirs };
    const arLine = mixed.split("\n").findIndex((l) => l.includes("هذه")) + 1;
    await caretTo(page, arLine, 3);
    await page.waitForTimeout(200);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(200);
    await shot(page, "12-mixed-scripts-caret-in-rtl-line");
    await context.close();
  }

  // ---- 11. accessibility: axe on the editor page ----
  {
    const axeSrc = readFileSync(
      join(homedir(), ".cache", "fwmd-harness-axe", "node_modules", "axe-core", "axe.min.js"),
      "utf8",
    );
    const context = await browser.newContext({
      viewport: { width: 1000, height: 800 },
      bypassCSP: true,
    });
    const page = await context.newPage();
    await page.addInitScript(
      ([t, c]) => {
        window.__FWMD_TEXT__ = t;
        window.__FWMD_CONFIG__ = c;
        window.__FWMD_DEBUG__ = true;
      },
      [tam, TAMIL],
    );
    await page.goto(url);
    await page.waitForSelector(".cm-line");
    await page.evaluate(axeSrc);
    const res = await page.evaluate(async () => {
      const r = await window.axe.run(document, { resultTypes: ["violations"] });
      return r.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.length,
        help: v.help,
      }));
    });
    m.accessibility = {
      axeViolations: res,
      role: await page.getAttribute(".cm-content", "role"),
      ariaLabel: await page.getAttribute(".cm-content", "aria-label"),
      ariaMultiline: await page.getAttribute(".cm-content", "aria-multiline"),
    };
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}
writeFileSync(join(outDir, "metrics.json"), JSON.stringify(m, null, 2));
console.log(JSON.stringify(m, null, 2));

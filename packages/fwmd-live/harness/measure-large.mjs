// Open time, keystroke latency and scroll cost on a large generated Guide, for two builds of the harness taken in
// interleaved rounds (A B A B ...) so a load spike hits both. Usage:
//   node measure-large.mjs <bytes> <rounds> <label=distDir> [<label=distDir> ...]
// Each distDir is a built harness (dist/harness); the editor of each is opened on the same text, public data only.
import { loadavg } from "node:os";
import { largeDoc } from "./large-doc.mjs";
import { launch, open } from "./lib.mjs";

const [bytesArg, roundsArg, ...builds] = process.argv.slice(2);
// "gloss:N" is a Guide of N lines of numbered glosses, five words each (what a tam Guide is mostly made of).
const text = bytesArg.startsWith("gloss:")
  ? glossDoc(Number(bytesArg.slice(6)))
  : largeDoc(Number(bytesArg));
function glossDoc(lineCount) {
  const out = ["---", "fwmd: 1", 'vernacular: "qaa"', 'analysis: "en"', "---", ""];
  for (let i = 0; out.length < lineCount; i++) {
    out.push(
      `Example ${i}.`,
      "",
      "```{.gloss #g" + i + "}",
      `\\tx-qaa  ndapalita wa kitabu changu ${i}`,
      "\\mb-qaa  nda-pal-it-a wa kitab-u chang-u " + i,
      "\\ge-en   1SG-go-PST-FV of book-NOM mine-NOM x",
      "\\ft-en   I went",
      "```",
      "",
    );
  }
  return out.join("\n");
}
const lines = text.split("\n");
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? 0;
const r1 = (n) => Math.round(n * 10) / 10;
const browser = await launch();
const rows = [];

async function measure(label, dist) {
  process.env.HARNESS_DIST = dist;
  const { server, url } = await (await import("./lib.mjs")).serve();
  const wall0 = performance.now();
  const { page, context, errors } = await open(browser, url, text);
  const openMs = performance.now() - wall0;
  const init = await page.evaluate(() => {
    const [a] = performance.getEntriesByName("fwmd:init:start");
    const [b] = performance.getEntriesByName("fwmd:init:end");
    return b.startTime - a.startTime;
  });
  // Decorations are kept by the editor after the first parse; let the idle parse and the first rebuilds settle.
  await page.waitForTimeout(3000);
  const found = lines.findIndex((l, i) => i > lines.length * 0.4 && /\]\{\.v\}/.test(l)) + 1;
  const target = found > 0 ? found : Math.floor(lines.length * 0.4);
  await page.evaluate((n) => {
    const v = window.__fwmd.view;
    v.scrollDOM.scrollTop = v.lineBlockAt(v.state.doc.line(n).from).top - 20;
  }, target);
  await page.waitForTimeout(1500);
  await page.evaluate((n) => {
    const v = window.__fwmd.view;
    v.focus();
    const l = v.state.doc.line(n);
    v.dispatch({ selection: { anchor: l.from + 5 }, scrollIntoView: true });
    window.__lat = [];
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
      window.__lat.push(performance.now() - t0);
    }).observe(document.querySelector(".cm-content"), {
      childList: true,
      characterData: true,
      subtree: true,
    });
    Object.assign(window.__fwmd.stats, { rebuilds: 0, totalMs: 0, maxMs: 0, parseMs: 0 });
  }, target);
  await page.waitForTimeout(500);
  for (const ch of "abcdefghijklmnopqrstuvwxyzabcd") await page.keyboard.type(ch, { delay: 30 });
  await page.waitForTimeout(300);
  const typed = await page.evaluate(() => ({ lat: window.__lat, s: { ...window.__fwmd.stats } }));
  await page.evaluate(() => {
    window.__long = [];
    new PerformanceObserver((l) =>
      window.__long.push(...l.getEntries().map((e) => e.duration)),
    ).observe({
      entryTypes: ["longtask"],
    });
    window.__fwmd.view.scrollDOM.scrollTop = 0;
  });
  await page.mouse.move(400, 400);
  // Main-thread seconds the scroll cost (Chromium's own task clock), beside the long-task count: the count is
  // 0 or 1 on a quiet machine and says little; the task clock moves with every widget built.
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  const task = async () =>
    (await cdp.send("Performance.getMetrics")).metrics.find((x) => x.name === "TaskDuration").value;
  const task0 = await task();
  await page.evaluate(() =>
    Object.assign(window.__fwmd.cards, {
      built: 0,
      totalMs: 0,
      maxMs: 0,
      glossBuilt: 0,
      glossMs: 0,
    }),
  );
  for (let i = 0; i < 60; i++) {
    await page.mouse.wheel(0, 1500);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(500);
  const scrollTaskMs = ((await task()) - task0) * 1000;
  const long = await page.evaluate(() => window.__long);
  const cards = await page.evaluate(() => ({ ...window.__fwmd.cards }));
  const heap = await page.evaluate(() => performance.memory?.usedJSHeapSize / 1048576);
  await context.close();
  server.close();
  return {
    label,
    load: r1(loadavg()[0]),
    openMs: r1(openMs),
    initMs: r1(init),
    keyDomMedianMs: r1(median(typed.lat)),
    keyDomMaxMs: r1(Math.max(...typed.lat)),
    decoMsPerRebuild: r1(typed.s.totalMs / Math.max(1, typed.s.rebuilds)),
    decoMsMax: r1(typed.s.maxMs),
    parseMsPerRebuild: r1((typed.s.parseMs ?? 0) / Math.max(1, typed.s.rebuilds)),
    scrollTaskMs: r1(scrollTaskMs),
    cardsBuilt: cards.built,
    cardMsTotal: r1(cards.totalMs),
    cardMsMax: r1(cards.maxMs),
    glossBuilt: cards.glossBuilt,
    glossMs: r1(cards.glossMs),
    scrollLongTasks: long.length,
    scrollLongestMs: r1(Math.max(0, ...long)),
    heapMB: r1(heap),
    errors: errors.length,
  };
}

for (let round = 1; round <= Number(roundsArg); round++) {
  for (const b of builds) {
    const [label, dist] = b.split("=");
    const row = { round, ...(await measure(label, dist)) };
    rows.push(row);
    console.log(JSON.stringify(row));
  }
}
await browser.close();
// The quietest round: the one with the lowest summed open + keystroke median, over all builds.
const score = (round) =>
  rows.filter((r) => r.round === round).reduce((a, r) => a + r.openMs + r.keyDomMedianMs * 100, 0);
const best = [...new Set(rows.map((r) => r.round))].sort((a, b) => score(a) - score(b))[0];
console.log("QUIETEST", best);
for (const r of rows.filter((r) => r.round === best)) console.log(JSON.stringify(r));

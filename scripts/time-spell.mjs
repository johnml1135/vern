// Times the spell check of one long Tamil document on the real read path (#238): `extractSource` once per version,
// `routedWordsOfText` per batch (real segment op), `SpellController` batches, the real PanGloss `check`.
// Prints the time to the first squiggles, the time to the whole document and the peak memory of this process and
// of PanGloss. A note in a PR, never a gate.
//
// Usage: PANGLOSS_BIN=<pangloss> VERN_SAMPLE_FWDATA=<tam.fwdata from the pinned tam-v0.1.0 sample> \
//        [LINES=56000] [WORDS_PER_LINE=8] [EXT=txt|md] [WRONG=0.06] [EXTRACT=once|every] node scripts/time-spell.mjs
//   EXTRACT=every extracts the whole document again for each batch (the way it was before #238).
// The words are the Tamil words of the sample project's lexicon that PanGloss accepts, drawn with a Zipf curve,
// with WRONG of them spoiled (a changed letter, every 7th of those a Latin x).
import { readdirSync, readFileSync } from "node:fs";
import {
  extractSource,
  routedWordsOfText,
  ServeEngine,
  SpellEngine,
} from "../packages/engine/src/index.ts";
import { DEFAULT_SEVERITY } from "../packages/vscode/src/spell-checker.ts";
import { SpellController } from "../packages/vscode/src/spell-controller.ts";

const bin = process.env.PANGLOSS_BIN;
const fwdata = process.env.VERN_SAMPLE_FWDATA;
if (!bin || !fwdata) {
  console.error("set PANGLOSS_BIN and VERN_SAMPLE_FWDATA");
  process.exit(2);
}
const LINES = Number(process.env.LINES ?? 56_000);
const PER_LINE = Number(process.env.WORDS_PER_LINE ?? 8);
const WRONG = Number(process.env.WRONG ?? 0.06);
const EVERY = process.env.EXTRACT === "every";
const EXT = process.env.EXT ?? "txt";

// A small seeded generator, so a rerun makes the same document.
let seed = 238;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

const ignoredWords = new Set();
const engine = new ServeEngine({ command: bin, readyTimeoutMs: 120_000, guess: false });
const peak = { rss: 0 };
const sample = setInterval(() => {
  peak.rss = Math.max(peak.rss, process.memoryUsage().rss);
}, 50);

const childPeakMb = () => {
  let best = 0;
  for (const pid of readdirSync("/proc").filter((d) => /^\d+$/.test(d))) {
    try {
      const s = readFileSync(`/proc/${pid}/status`, "utf8");
      if (Number(/PPid:\s+(\d+)/.exec(s)?.[1]) !== process.pid) continue;
      best = Math.max(best, Number(/VmHWM:\s+(\d+)/.exec(s)?.[1] ?? 0) / 1024);
    } catch {}
  }
  return best;
};

// CPU seconds (user + system) of this process and of its PanGloss child, so a busy machine does not hide a change.
const cpuNow = () => {
  const own = process.cpuUsage();
  let child = 0;
  for (const pid of readdirSync("/proc").filter((d) => /^\d+$/.test(d))) {
    try {
      const f = readFileSync(`/proc/${pid}/stat`, "utf8");
      const rest = f.slice(f.lastIndexOf(")") + 2).split(" ");
      if (Number(rest[1]) !== process.pid) continue;
      child += (Number(rest[11]) + Number(rest[12])) / 100;
    } catch {}
  }
  return { node: (own.user + own.system) / 1e6, pg: child };
};

try {
  const loaded = await engine.loadProject(fwdata);
  if (!loaded.ok) throw new Error(loaded.error.message);

  // Candidate words: the Tamil tokens of the project's lexicon. Keep those PanGloss accepts.
  const raw = readFileSync(fwdata, "utf8");
  const candidates = new Set();
  for (const m of raw.matchAll(/<(?:AUni|Run) ws="ta"[^>]*>([^<]*)</g))
    for (const t of m[1].normalize("NFC").matchAll(/[\u0B80-\u0BFF]{2,}/g)) candidates.add(t[0]);
  const list = [...candidates];
  const accepted = [];
  for (let i = 0; i < list.length; i += 500) {
    const chunk = list.slice(i, i + 500);
    const r = await engine.check(chunk);
    if (!r.ok) throw new Error(r.error.message);
    r.value.forEach((v, j) => {
      if (v.status === "accepted") accepted.push(chunk[j]);
    });
  }
  console.log(`candidate Tamil words ${list.length}, accepted by the grammar ${accepted.length}`);
  if (accepted.length < 20) throw new Error("too few accepted words to build a document");

  // Zipf draw over the accepted words.
  const weights = accepted.map((_, i) => 1 / (i + 1));
  const cum = [];
  weights.reduce((a, w, i) => {
    cum[i] = a + w;
    return a + w;
  }, 0);
  const total = cum[cum.length - 1];
  const draw = () => {
    const x = rnd() * total;
    let lo = 0;
    let hi = cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    return accepted[lo];
  };
  const lines = [];
  let spoiled = 0;
  for (let l = 0; l < LINES; l++) {
    const ws = [];
    for (let k = 0; k < PER_LINE; k++) {
      let w = draw();
      if (rnd() < WRONG) {
        spoiled++;
        w =
          spoiled % 7 === 0
            ? `${w}x`
            : w.slice(0, -1) + accepted[Math.floor(rnd() * accepted.length)][0];
      }
      ws.push(w);
    }
    lines.push(ws.join(" "));
  }
  const text = `${lines.join("\n")}\n`;
  const words = LINES * PER_LINE;
  const distinct = new Set(text.split(/\s+/)).size;
  console.log(
    `document: ${LINES} lines, ${words} words, ${(text.length / 1e6).toFixed(2)} M chars, ${spoiled} spoiled, ${distinct} distinct words`,
  );

  const spell = new SpellEngine(engine);
  const routing = {
    catalog: [{ project: fwdata, vernacular: ["ta"] }],
    defaultProject: fwdata,
    sources: () => ({ default: "ta" }),
    segmenterOf: async () => ({ ok: true, value: engine }),
  };
  const doc = { key: `file:///big.${EXT}`, version: 1, text, visible: [[0, 3000]] };
  const file = { path: `big.${EXT}`, text };
  let extraction;
  let extractMs = 0;
  let reads = 0;
  const t0 = performance.now();
  let firstPublish;
  let firstFinding;
  let lastPublish;
  let publishes = 0;
  let findings = 0;
  const controller = new SpellController({
    settings: () => ({ enabled: true, severity: DEFAULT_SEVERITY, debounceMs: 0 }),
    eligible: () => true,
    words: async (_d, signal, range) => {
      reads++;
      let ex;
      if (EVERY) ex = undefined;
      else {
        if (extraction === undefined) {
          const s = performance.now();
          const got = await extractSource(file, { signal });
          extractMs += performance.now() - s;
          if (!got.ok) throw new Error(got.error.message);
          extraction = got;
        }
        ex = extraction.value;
      }
      const r = await routedWordsOfText(file, {
        routing,
        signal,
        ...(ex !== undefined ? { extraction: ex } : {}),
        ...(range ? { range } : {}),
      });
      if (!r.ok) throw new Error(r.error.message);
      return r.value.words;
    },
    visible: (d) => d.visible,
    length: (d) => d.text.length,
    align: (d, [a, b]) => {
      const s = d.text.lastIndexOf("\n", a - 1) + 1;
      const e = d.text.indexOf("\n", b);
      return [s, e < 0 ? d.text.length : e + 1];
    },
    spellOf: async () => spell,
    ignored: async () => ignoredWords,
    publish: (_d, f) => {
      const now = performance.now() - t0;
      publishes++;
      findings = f.length;
      firstPublish ??= now;
      if (f.length > 0) firstFinding ??= now;
      lastPublish = now;
    },
    clear: () => {},
    log: (l) => console.log(`  log: ${l}`),
  });
  // Wait until a run has begun and then ended (progress is undefined between runs).
  const settle = async (from) => {
    let began = false;
    for (;;) {
      await new Promise((r) => setTimeout(r, 20));
      const p = controller.progressOf(doc.key);
      if (p) began = true;
      else if (began && controller.outcomeOf(doc.key)) return;
      if (performance.now() - from > 20 * 60_000) throw new Error("timed out after 20 minutes");
    }
  };
  controller.schedule(doc, 0);
  await settle(t0);
  const end = performance.now() - t0;
  console.log(
    `extraction: ${EVERY ? "again for every batch" : `once (${extractMs.toFixed(0)} ms)`}; ${reads} reads`,
  );
  console.log(
    `time to first squiggles: ${firstFinding?.toFixed(0)} ms (first publish ${firstPublish?.toFixed(0)} ms)`,
  );
  console.log(
    `time to whole document:  ${end.toFixed(0)} ms (last publish ${lastPublish?.toFixed(0)} ms)`,
  );
  console.log(
    `publishes ${publishes}, findings ${findings}, outcome ${controller.outcomeOf(doc.key)}`,
  );
  // Re-checks (#459 follow-up): one word edited in the middle of the file, then a refresh of the whole document.
  const mid = text.indexOf("\n", Math.floor(text.length / 2)) - 3;
  const edited = `${text.slice(0, mid)}q${text.slice(mid + 1)}`;
  // A re-check can end between two polls, so its time is the last publish after it began, once nothing came for 1 s.
  const quiet = async (from) => {
    publishes = 0;
    for (;;) {
      await new Promise((r) => setTimeout(r, 50));
      if (publishes > 0 && performance.now() - t0 - lastPublish > 1000)
        return lastPublish + t0 - from;
      if (performance.now() - from > 20 * 60_000) throw new Error("timed out after 20 minutes");
    }
  };
  const t1 = performance.now();
  controller.schedule({ ...doc, version: 2, text: edited }, 0, [
    { start: mid, oldLength: 1, newLength: 1 },
  ]);
  const editMs = await quiet(t1);
  console.log(`re-check after one-word edit in the middle: ${editMs.toFixed(0)} ms`);
  const c0 = cpuNow();
  const t2 = performance.now();
  controller.refresh([{ ...doc, version: 2, text: edited }]);
  const refreshMs = await quiet(t2);
  const c1 = cpuNow();
  const refreshCpu = { node: c1.node - c0.node, pg: c1.pg - c0.pg };
  console.log(`re-check after refresh of the whole file: ${refreshMs.toFixed(0)} ms`);
  console.log(
    `refresh CPU: node ${refreshCpu.node.toFixed(1)} s, PanGloss ${refreshCpu.pg.toFixed(1)} s`,
  );
  // A quick-fix ask for one wrong word, then the same ask again (a repeat).
  const probe = edited.split(/\s+/).find((w) => w.endsWith("x")) ?? "";
  const ask = async () => {
    const a = performance.now();
    await spell.suggestions(probe);
    return Math.round(performance.now() - a);
  };
  const askFirst = await ask();
  const askRepeat = await ask();
  console.log(`quick-fix ask: first ${askFirst} ms, repeat ${askRepeat} ms`);
  // "Ignore word" on that wrong word: how many `check` requests it costs, and when its squiggles go.
  let checkAsks = 0;
  const realCheck = engine.check.bind(engine);
  engine.check = (...a) => {
    checkAsks++;
    return realCheck(...a);
  };
  const doc2 = { ...doc, version: 2, text: edited };
  // Wait until the document's run has ended and nothing more comes, so the ask below starts from a settled state.
  for (;;) {
    await new Promise((r) => setTimeout(r, 200));
    if (!controller.progressOf(doc.key) && performance.now() - t0 - lastPublish > 2000) break;
  }
  const held = controller.findings(doc.key);
  const pick = held[Math.floor(held.length / 2)];
  const target = pick?.word ?? probe;
  const mine = held.filter((f) => f.word === target).length;
  const t3 = performance.now();
  let goneAt;
  let dip = held.length - mine;
  ignoredWords.add(target);
  publishes = 0;
  if (typeof controller.dropWords === "function")
    controller.dropWords([doc2], pick?.lang, [target]);
  else controller.refresh([doc2]);
  for (;;) {
    const now = controller.findings(doc.key);
    if (goneAt === undefined && !now.some((f) => f.word === target))
      goneAt = performance.now() - t3;
    if (goneAt !== undefined) dip = Math.min(dip, now.length);
    if (goneAt !== undefined && performance.now() - t3 > goneAt + 1500) {
      if (publishes === 0 || performance.now() - t0 - lastPublish > 1000) break;
    }
    if (performance.now() - t3 > 10 * 60_000) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  const ignoreDone = publishes > 0 ? lastPublish + t0 - t3 : 0;
  console.log(
    `ignore word (${mine} occurrences of ${held.length} findings): check requests ${checkAsks}, its squiggles gone at ${goneAt?.toFixed(0)} ms, settled ${ignoreDone.toFixed(0)} ms, fewest findings meanwhile ${dip} (expected ${held.length - mine})`,
  );
  console.log(
    `IGNORE ${JSON.stringify({ checkAsks, goneAt: Math.round(goneAt ?? -1), settled: Math.round(ignoreDone), lowest: dip, expected: held.length - mine })}`,
  );
  console.log(
    `RESULT ${JSON.stringify({ first: Math.round(firstFinding ?? -1), whole: Math.round(end), edit: Math.round(editMs), refresh: Math.round(refreshMs), rssMb: Math.round(peak.rss / 1048576), pgMb: Math.round(childPeakMb()), distinct, refreshCpuNode: Math.round(refreshCpu.node * 10) / 10, refreshCpuPg: Math.round(refreshCpu.pg * 10) / 10, totalCpu: cpuNow(), askFirst, askRepeat })}`,
  );
  console.log(
    `peak RSS: this process ${(peak.rss / 1048576).toFixed(0)} MB, PanGloss ${childPeakMb().toFixed(0)} MB`,
  );
} finally {
  clearInterval(sample);
  await engine.dispose();
}

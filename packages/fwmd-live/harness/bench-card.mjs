// What one gloss card costs to build in Chromium, three ways, interleaved: the old path (parse, then a React root per
// card), the parse then plain DOM, and the current widget (the fence read directly, then plain DOM). Usage:
//   node bench-card.mjs [iterations]   (from the repository root)
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { launch } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const n = Number(process.argv[2] ?? 300);
const entry = `
import { GDR_TABLE_STYLES, parse } from "@vern/fwmd";
import { GuideView } from "@vern/ui/guide-view";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createElement } from "react";
import { DEFAULT_CONFIG } from ${JSON.stringify(join(here, "../src/config.ts"))};
import { glossElement } from ${JSON.stringify(join(here, "../src/gloss-dom.ts"))};
import { GuideBlockWidget } from ${JSON.stringify(join(here, "../src/widgets.tsx"))};
const cfg = { ...DEFAULT_CONFIG, vernacular: "qaa", analysis: "en", writingSystems: { qaa: { font: "Doulos SIL", direction: "ltr" }, en: { font: "Charis SIL", direction: "ltr" } } };
const src = "\`\`\`{.gloss #g1}\\n\\\\tx-qaa  ndapalita wa\\n\\\\mb-qaa  nda-pal-it-a wa\\n\\\\ge-en   1SG-go-PST-FV of\\n\\\\ps-en   pro-v-v-v p\\n\\\\ft-en   I went\\n\`\`\`";
const opts = { tableStyles: GDR_TABLE_STYLES, vernacular: "qaa", analysis: "en" };
const old = () => {
  const dom = document.createElement("div");
  const parsed = parse(src, opts);
  const root = createRoot(dom);
  flushSync(() => root.render(createElement(GuideView, { numbered: false, firstLabel: "2", document: { ...parsed, frontMatter: { fwmd: 1, writingSystems: cfg.writingSystems } } })));
  return [dom, () => root.unmount()];
};
const parsedPlain = () => {
  const dom = document.createElement("div");
  const parsed = parse(src, opts);
  dom.append(glossElement(parsed.blocks[0], opts, cfg.writingSystems, "2"));
  return [dom, () => {}];
};
const current = () => [new GuideBlockWidget(src, cfg, "gloss", undefined, "2").toDOM(), () => {}];
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
window.bench = (n) => {
  const t = { old: [], parsedPlain: [], current: [] };
  const tb = { old: [], parsedPlain: [], current: [] };
  const host = document.body;
  for (let i = 0; i < n + 20; i++) {
    for (const [k, f] of Object.entries({ old, parsedPlain, current })) {
      const t0 = performance.now();
      const [dom, undo] = f();
      host.append(dom);
      // layout is part of a card's cost: CodeMirror measures it right after toDOM
      const built = performance.now() - t0;
      if (i >= 20) tb[k].push(built);
      dom.getBoundingClientRect();
      const ms = performance.now() - t0;
      if (i >= 20) t[k].push(ms);
      undo();
      dom.remove();
    }
  }
  const r3 = (x) => Math.round(x * 1000) / 1000;
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, { buildMedianMs: r3(median(tb[k])), medianMs: Math.round(median(v) * 1000) / 1000, p90Ms: Math.round([...v].sort((a, b) => a - b)[Math.floor(v.length * 0.9)] * 1000) / 1000 }]));
};
`;
const r = await build({
  stdin: { contents: entry, resolveDir: join(here, "../../.."), loader: "tsx" },
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  loader: { ".css": "empty" },
  conditions: ["browser"],
  define: { "process.env.NODE_ENV": '"production"' },
  jsx: "automatic",
});
const browser = await launch();
const page = await browser.newPage();
await page.setContent("<body></body>");
await page.addScriptTag({
  content: r.outputFiles[0].contents ? new TextDecoder().decode(r.outputFiles[0].contents) : "",
});
console.log(JSON.stringify(await page.evaluate((n) => window.bench(n), n)));
await browser.close();

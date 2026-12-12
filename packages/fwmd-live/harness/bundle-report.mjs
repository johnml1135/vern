// What the webview bundle is made of: esbuild's metafile grouped by npm package, minified like the vite build.
// Usage: node bundle-report.mjs  (prints JSON)
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const r = await build({
  entryPoints: [join(root, "packages/vscode/webview/fwmd-editor.ts")],
  bundle: true,
  minify: true,
  format: "iife",
  platform: "browser",
  write: false,
  metafile: true,
  loader: { ".css": "empty", ".ttf": "empty", ".woff2": "empty" },
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  absWorkingDir: root,
});
const out = Object.values(r.metafile.outputs)[0];
const groups = {};
for (const [file, info] of Object.entries(out.inputs)) {
  const m = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(file);
  const key = m
    ? m[1]
    : file.startsWith("packages/")
      ? file.split("/").slice(0, 2).join("/")
      : "other";
  groups[key] = (groups[key] ?? 0) + info.bytesInOutput;
}
const top = Object.entries(groups).sort((a, b) => b[1] - a[1]);
const total = r.outputFiles[0].contents.length;
const rollup = (re) => top.filter(([k]) => re.test(k)).reduce((s, [, v]) => s + v, 0);
console.log(
  JSON.stringify(
    {
      totalKB: Math.round(total / 1024),
      gzipKB: Math.round(gzipSync(r.outputFiles[0].contents).length / 1024),
      codemirrorAndLezerKB: Math.round(rollup(/^@(codemirror|lezer)\//) / 1024),
      reactKB: Math.round(rollup(/^react(-dom)?$|^scheduler$/) / 1024),
      fwmdParserAndMicromarkKB: Math.round(
        rollup(
          /^packages\/fwmd$|micromark|mdast|unist|decode-named|character-entities|devlop|ccount|unified|vfile|estree|style-to|yaml/,
        ) / 1024,
      ),
      uiAndFwmdLiveKB: Math.round(rollup(/^packages\/(ui|fwmd-live)$/) / 1024),
      top: top.slice(0, 30).map(([k, v]) => [k, Math.round(v / 1024)]),
    },
    null,
    2,
  ),
);

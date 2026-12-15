// #360: the live editor's page (CodeMirror, Lezer and the parser; no React since #390) is its own webview entry, so a Guide preview
// or the extension host never loads it. The editor opens it only when a live editor opens (priority "option").
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";
import { extractBundleOptions } from "../build-grammars.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const EDITOR_ONLY = /node_modules\/@(codemirror|lezer)\/|packages\/fwmd-live\//;

async function inputs(entry: string, web: boolean) {
  const r = await build({
    entryPoints: [entry],
    bundle: true,
    minify: web,
    write: false,
    metafile: true,
    absWorkingDir: root,
    logLevel: "silent",
    ...(web
      ? {
          format: "iife",
          platform: "browser",
          loader: { ".css": "empty", ".ttf": "empty", ".woff2": "empty" },
          jsx: "automatic",
          define: { "process.env.NODE_ENV": '"production"' },
          // One markdown-it, the CommonJS build, as vite.guide.config.ts does.
          alias: { "markdown-it": `${root}node_modules/markdown-it/dist/index.cjs.js` },
        }
      : {
          format: "cjs",
          platform: "node",
          external: ["vscode", "playwright-core"],
          ...extractBundleOptions,
        }),
  });
  const out = Object.values(r.metafile.outputs)[0];
  return {
    files: Object.keys(out?.inputs ?? {}),
    gzipKB: gzipSync(r.outputFiles[0]?.contents ?? new Uint8Array()).length / 1024,
  };
}

describe("the live editor loads only when a live editor opens (#360)", () => {
  it("the Guide preview page has none of the editor", async () => {
    const guide = await inputs("packages/vscode/webview/guide.tsx", true);
    expect(guide.files.filter((f) => EDITOR_ONLY.test(f))).toEqual([]);
    // Budget: about 158 KB gzipped since the preview draws its text with markdown-it-fwmd (#318; it was about 80 KB);
    // the editor page is about 235 KB.
    expect(guide.gzipKB).toBeLessThan(175);
  }, 30_000);

  it("the Guide page's renderer runs once bundled for the browser (#318)", async () => {
    // A bundle that throws at load leaves the preview blank, which no unit test of the source sees.
    const r = await build({
      entryPoints: ["packages/ui/src/guide-html.ts"],
      bundle: true,
      write: false,
      absWorkingDir: root,
      logLevel: "silent",
      format: "iife",
      globalName: "g",
      platform: "browser",
      alias: { "markdown-it": `${root}node_modules/markdown-it/dist/index.cjs.js` },
    });
    const g = runInNewContext(`${r.outputFiles[0]?.text ?? ""}; g`) as {
      renderGuideBlocks: (d: unknown) => (string | undefined)[];
    };
    expect(typeof g.renderGuideBlocks).toBe("function");
  }, 30_000);

  it("the extension host does not bundle the editor's page", async () => {
    const host = await inputs("packages/vscode/src/extension.ts", false);
    // The host keeps the document with @codemirror/state's changes; the view, the language layer and React are the page's.
    expect(
      host.files.filter((f) =>
        /node_modules\/(@codemirror\/(view|language|commands|lint|search)|@lezer|react-dom)\//.test(
          f,
        ),
      ),
    ).toEqual([]);
    expect(host.files.filter((f) => f.includes("webview/fwmd-editor"))).toEqual([]);
  }, 60_000);

  it("the editor page carries no React: its cards are plain DOM (#390)", async () => {
    const editor = await inputs("packages/vscode/webview/fwmd-editor.ts", true);
    expect(
      editor.files.filter((f) => /node_modules\/(react|react-dom|scheduler)\//.test(f)),
    ).toEqual([]);
  }, 30_000);

  it("the editor page is the one that carries it, so the check above sees something", async () => {
    const editor = await inputs("packages/vscode/webview/fwmd-editor.ts", true);
    expect(editor.files.some((f) => EDITOR_ONLY.test(f))).toBe(true);
  }, 30_000);
});

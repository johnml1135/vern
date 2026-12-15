// #360: the live editor's page (CodeMirror, Lezer and the parser; no React since #390) is its own webview entry, so a Guide preview
// or the extension host never loads it. The editor opens it only when a live editor opens (priority "option").

import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";
import { parse } from "@vern/fwmd";
import { build } from "esbuild";
import { loadConfigFromFile, build as viteBuild } from "vite";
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
          alias: {
            "markdown-it": createRequire(import.meta.url).resolve("markdown-it/dist/index.cjs.js"),
          },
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
    // Budget: about 152 KB gzipped since the preview draws its text with markdown-it-fwmd (#318; it was about 78 KB,
    // accepted by the owner); the editor page is about 235 KB.
    expect(guide.gzipKB).toBeLessThan(160);
  }, 30_000);

  it("the Guide page's renderer, built by the real vite config, draws a Guide (#318)", async () => {
    // A bundle that throws at load, or at the first draw, leaves the preview blank; no unit test of the source sees it.
    // The page's own vite config (its alias and plugins) builds the renderer's module, which is run and called here.
    const configFile = join(root, "packages/vscode/vite.guide.config.ts");
    const loaded = await loadConfigFromFile({ command: "build", mode: "production" }, configFile);
    const built = await viteBuild({
      configFile: false,
      root,
      logLevel: "silent",
      resolve: loaded?.config.resolve,
      define: loaded?.config.define,
      build: {
        write: false,
        minify: true,
        lib: { entry: "packages/ui/src/guide-html.ts", formats: ["iife"], name: "g" },
      },
    });
    const outputs = (Array.isArray(built) ? built : [built]).flatMap((b) =>
      "output" in b ? b.output : [],
    );
    const code = outputs.find((o) => o.type === "chunk")?.code ?? "";
    const g = runInNewContext(`${code}; g`) as {
      renderGuideBlocks: (d: unknown) => (string | undefined)[];
    };
    const doc = parse(
      "---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n[x]{lang=seh} and *y*\n",
    );
    expect(g.renderGuideBlocks(doc)).toEqual([
      expect.stringContaining(
        '<span lang="seh" dir="ltr" style="font-family: \'Charis SIL\'">x</span>',
      ),
    ]);
  }, 60_000);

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

// The extension host bundle holds no webview page: the search, analysis and Root finder pages are their own entries,
// so opening the extension never loads React or a page's code (#360, from when the live editor had its own page).

import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";
import { extractBundleOptions } from "../build-grammars.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));

describe("the extension host bundle", () => {
  it("does not bundle a webview page or React", async () => {
    const r = await build({
      entryPoints: ["packages/vscode/src/extension.ts"],
      bundle: true,
      write: false,
      metafile: true,
      absWorkingDir: root,
      logLevel: "silent",
      format: "cjs",
      platform: "node",
      external: ["vscode"],
      ...extractBundleOptions,
    });
    const files = Object.keys(Object.values(r.metafile.outputs)[0]?.inputs ?? {});
    expect(files.filter((f) => /node_modules\/(react|react-dom|scheduler)\//.test(f))).toEqual([]);
    expect(files.filter((f) => f.startsWith("packages/vscode/webview/"))).toEqual([]);
  }, 60_000);
});

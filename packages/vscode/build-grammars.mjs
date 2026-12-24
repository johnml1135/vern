import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { CODE_LANGUAGES, grammarFile, RUNTIME_FILE } from "@vern/extract";

const require = createRequire(import.meta.url);

/** Copies the tree-sitter runtime and the code grammars to `<dist>/grammars`; returns the directory. */
export function copyGrammars(dist) {
  const out = join(dist, "grammars");
  mkdirSync(out, { recursive: true });
  copyFileSync(
    require.resolve("web-tree-sitter/web-tree-sitter.wasm"),
    join(out, `${RUNTIME_FILE}.wasm`),
  );
  const src = join(dirname(require.resolve("@vscode/tree-sitter-wasm/package.json")), "wasm");
  for (const lang of CODE_LANGUAGES) {
    const f = `${grammarFile(lang)}.wasm`;
    copyFileSync(join(src, f), join(out, f));
  }
  return out;
}

const machineCorporaCjs = require.resolve("@sillsdev/machine/corpora");

/** Copies `@sillsdev/machine`'s USFM stylesheets next to a CJS bundle (`usfm-stylesheet.cjs` resolves via `__filename`). */
export function copyUsfmStylesheets(dir) {
  mkdirSync(dir, { recursive: true });
  const src = dirname(machineCorporaCjs);
  for (const name of ["usfm.sty", "usfm_sb.sty"]) {
    copyFileSync(join(src, name), join(dir, name));
  }
}

/**
 * esbuild options that make @vern/extract bundle into the CJS extension. Three aliases, nothing
 * bundle-wide: jsonc-parser's UMD "main" has dynamic requires, so point it at its ESM build;
 * web-tree-sitter's ESM entry uses import.meta.url, which is empty in CJS, so point it at its
 * CommonJS entry; @sillsdev/machine/corpora's ESM entry uses import.meta.url to locate usfm.sty,
 * so point it at its CommonJS entry.
 */
export const extractBundleOptions = {
  alias: {
    "jsonc-parser": require.resolve("jsonc-parser/lib/esm/main.js"),
    "web-tree-sitter": require.resolve("web-tree-sitter"),
    "@sillsdev/machine/corpora": machineCorporaCjs,
  },
};

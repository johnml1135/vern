import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { RUNTIME_FILE, type WasmLoader } from "../src/index.ts";

const require = createRequire(import.meta.url);

/** Resolves the WASM files from node_modules, the way tests (not the bundle) find them. */
export const nodeModulesLoader: WasmLoader = async (file) => {
  const path =
    file === RUNTIME_FILE
      ? require.resolve("web-tree-sitter/web-tree-sitter.wasm")
      : join(
          dirname(require.resolve("@vscode/tree-sitter-wasm/package.json")),
          "wasm",
          `${file}.wasm`,
        );
  return new Uint8Array(await readFile(path));
};

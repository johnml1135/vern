import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type CodeExtractors, createCodeExtractors, grammarFile } from "@vern/extract";

export { grammarFile };

/** Code extractors that read grammars from `<extensionPath>/dist/grammars` on first use of each language. */
export function loadCodeExtractors(extensionPath: string): CodeExtractors {
  const dir = join(extensionPath, "dist", "grammars");
  return createCodeExtractors(
    async (file) => new Uint8Array(await readFile(join(dir, `${file}.wasm`))),
  );
}

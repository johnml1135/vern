import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type CodeLanguage,
  createCodeExtractors,
  type Extractor,
  grammarFile,
} from "@vern/extract";

export { grammarFile };

/** Loads the code extractors from the grammars the build copied to `<extensionPath>/dist/grammars`. */
export function loadCodeExtractors(
  extensionPath: string,
  languages?: readonly CodeLanguage[],
): Promise<Record<string, Extractor>> {
  const dir = join(extensionPath, "dist", "grammars");
  return createCodeExtractors(
    async (file) => new Uint8Array(await readFile(join(dir, `${file}.wasm`))),
    languages,
  );
}

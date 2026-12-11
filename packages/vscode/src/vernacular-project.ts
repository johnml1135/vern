import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { CONFIG_FILE, CONFIG_VERSION } from "@vern/engine";
import type { VernacularMarks } from "./vernacular-style.ts";

/**
 * Writes the five marks as `vernacular` in `<folder>/.pangloss/pangloss.config.json`, the project file a team
 * shares, keeping every other field. A file that is not a version-1 JSON object is refused and left alone,
 * never overwritten. Written to a temp file and renamed, so a watcher never reads half a file.
 */
export async function writeProjectMarks(folder: string, marks: VernacularMarks): Promise<string> {
  const path = join(folder, CONFIG_FILE);
  let doc: Record<string, unknown> = { version: CONFIG_VERSION };
  let text: string | undefined;
  try {
    text = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  if (text !== undefined) {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      throw new Error(
        `${path} is not valid JSON (${e instanceof Error ? e.message : String(e)}); fix it first`,
      );
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
      throw new Error(`${path} must hold a JSON object; fix it first`);
    if ((raw as { version?: unknown }).version !== CONFIG_VERSION)
      throw new Error(`${path} has an unsupported version; fix it first`);
    doc = raw as Record<string, unknown>;
  }
  doc.vernacular = {
    color: marks.color,
    bold: marks.bold,
    italic: marks.italic,
    underline: marks.underline,
    font: marks.font,
  };
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
  await rename(tmp, path);
  return path;
}

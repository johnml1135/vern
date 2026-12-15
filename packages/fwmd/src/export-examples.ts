import type { FwmdDocument } from "./model.ts";

/** Stub for the red run: returns the source unchanged. */
export function exportExamples(doc: FwmdDocument): string {
  return doc.source?.text ?? "";
}

// The FieldWorks text a Guide working copy's links name, read through the project index for the preview. Read only:
// nothing here writes to FieldWorks; a change to that text goes through Motif Draft and a person's Apply.
import type { MultiStr, ProjectIndex } from "@vern/fieldworks";
import { documentLinkGuids, type FwmdDocument } from "@vern/fwmd";
import type { GuideReference } from "@vern/ui/host";

const first = (s: MultiStr, prefer: string[]) => {
  for (const ws of [...prefer, ...Object.keys(s)]) if (s[ws]) return s[ws] as string;
  return "";
};

export function guideReferences(
  document: FwmdDocument,
  index: ProjectIndex | undefined,
): Record<string, GuideReference> | undefined {
  if (!index) return undefined;
  const out: Record<string, GuideReference> = {};
  for (const guid of documentLinkGuids(document)) {
    const r = index.resolveReference(guid);
    if (!r) continue;
    const title = first(r.textTitle, [document.analysis, document.vernacular]) || "Untitled text";
    const parts = [title];
    if (r.paragraphNumber) parts.push(`paragraph ${r.paragraphNumber}`);
    if (r.segmentNumber) parts.push(`segment ${r.segmentNumber}`);
    out[guid.toLowerCase()] = {
      guid: r.guid,
      kind: r.kind,
      source: parts.join(", "),
      paragraphs: r.paragraphs.map((p) => ({
        runs: p.runs.map(({ ws, text }) => ({ ws, text })),
      })),
      omitted: r.omitted,
    };
  }
  return out;
}

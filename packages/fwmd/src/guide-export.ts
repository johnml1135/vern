// Motif's `guide show --format fw-md` for a whole Guide: one record file per section, concatenated, each with its
// own front matter (`record:` key) and its text inside `::: {field=...}` divs. `parse` refuses a record file,
// so this reads the sections and returns one ordinary fwmd document text for the viewer and the checks.

export interface GuideExportSection {
  /** The `record:` path, e.g. `/lists/GDR/GDR-1`. */
  record: string;
  title: string;
  description: string;
  discussion: string;
}

const FRONT =
  /^---[ \t]*\r?\n(?:(?!---|\.\.\.)[^\n]*\n)*?record:[^\n]*\n(?:(?!---|\.\.\.)[^\n]*\n)*?---[ \t]*(?:\n|$)/;

/** True when `text` opens with record-file front matter (a Guide export), not a document. */
export function isGuideExport(text: string): boolean {
  return FRONT.test(text.replace(/^﻿/, ""));
}

const opener = (l: string) => /^:{3,}[ \t]*[^:\s]/.test(l);
const closer = (l: string) => /^:{3,}[ \t]*$/.test(l);

/** Splits an export into its sections. Text between sections' fields is ignored. */
export function splitGuideExport(text: string): GuideExportSection[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  const sections: GuideExportSection[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!/^---[ \t]*$/.test(lines[i] ?? "")) {
      i++;
      continue;
    }
    let j = i + 1;
    let record: string | undefined;
    while (j < lines.length && !/^(---|\.\.\.)[ \t]*$/.test(lines[j] ?? "")) {
      const m = /^"?record"?:\s*"?([^"]*?)"?\s*$/.exec(lines[j] ?? "");
      if (m) record = m[1] ?? "";
      j++;
    }
    if (j >= lines.length || record === undefined) {
      i++;
      continue;
    }
    const s: GuideExportSection = { record, title: "", description: "", discussion: "" };
    i = j + 1;
    // Fields follow until the next front matter; a field is closed by the matching bare fence (divs nest).
    while (i < lines.length && !/^---[ \t]*$/.test(lines[i] ?? "")) {
      const f = /^:{3,}[ \t]*\{field=([A-Za-z]+)\}[ \t]*$/.exec(lines[i] ?? "");
      if (!f) {
        i++;
        continue;
      }
      let depth = 1;
      const body: string[] = [];
      i++;
      for (; i < lines.length; i++) {
        const l = lines[i] ?? "";
        if (opener(l)) depth++;
        else if (closer(l) && --depth === 0) break;
        body.push(l);
      }
      i++;
      const key = f[1] as string;
      const value = body.join("\n").trim();
      if (key === "title") s.title = value;
      else if (key === "description") s.description = value;
      else if (key === "discussion") s.discussion = value;
    }
    sections.push(s);
  }
  return sections;
}

// Motif wraps each fenced block in an unnamed paragraph style; the fence is a top-level block in a document.
const WRAPPED_FENCE =
  /^:{3,}[ \t]*\{custom-style=""\}[ \t]*\n(```motif-[a-z]+[ \t]*\n[\s\S]*?\n```)[ \t]*\n:{3,}[ \t]*$/gm;

/** One document text for the whole export: a `##` heading per section, then its description and discussion. */
export function guideExportToDocument(text: string): string {
  const out = ["---", "fwmd: 1", "---", ""];
  for (const s of splitGuideExport(text)) {
    out.push(`## ${s.title.replace(/\s+/g, " ")}`, "");
    if (s.description) out.push(s.description, "");
    if (s.discussion) out.push(s.discussion.replace(WRAPPED_FENCE, "$1"), "");
  }
  return `${out.join("\n").trimEnd()}\n`;
}

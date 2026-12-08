// Motif's `guide show --format fw-md` for a whole Guide: one record file per section, concatenated, each with its
// own front matter (`record:` key) and its text inside `::: {field=...}` divs. `parse` refuses a record file,
// so this reads the sections and returns one ordinary fwmd document for the viewer and the checks.
import type { Block, Finding, FwmdDocument, HeadingBlock, ParseOptions } from "./model.ts";
import { parse } from "./parse.ts";

export interface GuideExportSection {
  /** The `record:` path, e.g. `/lists/GDR/GDR-1`. */
  record: string;
  guid: string;
  parent: string;
  position: number | undefined;
  title: string;
  description: string;
  discussion: string;
  /** True when a field was still open at the next record, so the rest of it was cut there. */
  unclosed: boolean;
}

const clean = (text: string) => text.replace(/^﻿/, "").split(/\r?\n/);
const RULE = /^---[ \t]*$/;
const END = /^(---|\.\.\.)[ \t]*$/;
const RECORD_KEY = /^"?record"?:\s*"?([^"]*?)"?\s*$/;

/** The front matter at line `i`: its closing line and `record:` value, or null when it is not a record file's. */
function header(lines: string[], i: number): { end: number; fields: Map<string, string> } | null {
  if (!RULE.test(lines[i] ?? "")) return null;
  const fields = new Map<string, string>();
  let j = i + 1;
  while (j < lines.length && !END.test(lines[j] ?? "")) {
    const rec = RECORD_KEY.exec(lines[j] ?? "");
    if (rec) fields.set("record", rec[1] ?? "");
    else {
      const kv = /^"?([A-Za-z]+)"?:\s*"?([^"]*?)"?\s*$/.exec(lines[j] ?? "");
      if (kv) fields.set(kv[1] ?? "", kv[2] ?? "");
    }
    j++;
  }
  if (j >= lines.length || !fields.has("record")) return null;
  return { end: j, fields };
}

/** True when `text` opens with record-file front matter (a Guide export), not a document. */
export function isGuideExport(text: string): boolean {
  return header(clean(text), 0) !== null;
}

const opener = (l: string) => /^:{3,}[ \t]*[^:\s]/.test(l);
const closer = (l: string) => /^:{3,}[ \t]*$/.test(l);
const codeFence = (l: string) => /^(```|~~~)/.test(l);
const FIELD = /^:{3,}[ \t]*\{field=([A-Za-z]+)(?:[ \t]+ws=[^}\s]*)?\}[ \t]*$/;

/** Splits an export into its sections. Text between sections' fields is ignored. */
export function splitGuideExport(text: string): GuideExportSection[] {
  const lines = clean(text);
  const sections: GuideExportSection[] = [];
  let i = 0;
  while (i < lines.length) {
    const h = header(lines, i);
    if (!h) {
      i++;
      continue;
    }
    const pos = Number.parseInt(h.fields.get("position") ?? "", 10);
    const s: GuideExportSection = {
      record: h.fields.get("record") ?? "",
      guid: h.fields.get("guid") ?? "",
      parent: h.fields.get("parent") ?? "",
      position: Number.isNaN(pos) ? undefined : pos,
      title: "",
      description: "",
      discussion: "",
      unclosed: false,
    };
    i = h.end + 1;
    // The next record's front matter ends this one.
    const nextRecord = () => RULE.test(lines[i] ?? "") && header(lines, i) !== null;
    while (i < lines.length && !nextRecord()) {
      const f = FIELD.exec(lines[i] ?? "");
      if (!f) {
        i++;
        continue;
      }
      // A field closes at its matching bare fence; divs nest, and fenced code is text.
      let depth = 1;
      let fenced = false;
      const body: string[] = [];
      let closed = false;
      for (i++; i < lines.length; i++) {
        const l = lines[i] ?? "";
        if (!fenced && nextRecord()) break;
        if (codeFence(l)) fenced = !fenced;
        else if (!fenced) {
          if (opener(l)) depth++;
          else if (closer(l) && --depth === 0) {
            closed = true;
            break;
          }
        }
        body.push(l);
      }
      if (closed) i++;
      else s.unclosed = true;
      const key = f[1] as string;
      const value = body.join("\n").trim();
      // The first field of a name wins: later ones are other writing systems' alternatives.
      if (key === "title" && !s.title) s.title = value;
      else if (key === "description" && !s.description) s.description = value;
      else if (key === "discussion" && !s.discussion) s.discussion = value;
    }
    sections.push(s);
  }
  return sections;
}

// Motif wraps each fenced block in an unnamed paragraph style; the fence is a top-level block in a document.
const WRAPPED_FENCE =
  /^:{3,}[ \t]*\{custom-style=""\}[ \t]*\n(```motif-[a-z]+[ \t]*\n[\s\S]*?\n```)[ \t]*\n:{3,}[ \t]*$/gm;

const heading = (s: GuideExportSection) =>
  s.title.replace(/\s+/g, " ").trim() || s.record.split("/").pop() || s.record || "Section";

function convert(text: string): {
  text: string;
  sections: { offset: number; s: GuideExportSection }[];
} {
  let out = "---\nfwmd: 1\n---\n\n";
  const at: { offset: number; s: GuideExportSection }[] = [];
  for (const s of splitGuideExport(text)) {
    at.push({ offset: out.length, s });
    // Level 1, so the discussion's own headings (levels 2 and 3) nest below it.
    out += `# ${heading(s)}\n\n`;
    if (s.description) out += `${s.description}\n\n`;
    if (s.discussion) out += `${s.discussion.replace(WRAPPED_FENCE, "$1")}\n\n`;
  }
  return { text: `${out.trimEnd()}\n`, sections: at };
}

/** One document text for the whole export: a level-1 heading per section, then its description and discussion. */
export function guideExportToDocument(text: string): string {
  return convert(text).text;
}

/**
 * Reads a whole export as one document. Each section's heading carries its `guid`, `parent` and `position`, so
 * `#guid-` links resolve; a field left open at the next record is a finding.
 */
export function parseGuideExport(text: string, options: ParseOptions = {}): FwmdDocument {
  const { text: body, sections } = convert(text);
  const doc = parse(body, options);
  const findings: Finding[] = doc.findings;
  for (const { offset, s } of sections) {
    const block = doc.blocks.find(
      (b: Block): b is HeadingBlock => b.kind === "heading" && b.range?.start === offset,
    );
    if (block) {
      if (s.guid) block.guid = s.guid;
      if (s.parent) block.parent = s.parent;
      if (s.position !== undefined) block.position = s.position;
    }
    if (s.unclosed) {
      const line = body.slice(0, offset).split("\n").length - 1;
      findings.push({
        id: "fwmd.export.unclosed-field",
        severity: "error",
        message: `A field of ${s.record} is not closed before the next record.`,
        range: { start: { line, character: 0 }, end: { line, character: 0 } },
      });
    }
  }
  return doc;
}

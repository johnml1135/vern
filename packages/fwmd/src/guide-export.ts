// Motif's `guide show --format fw-md` for a whole Guide: one record file per section, concatenated, each with its
// own front matter (`record:` key) and its text inside `::: {field=...}` divs. `parse` refuses a record file,
// so this reads the sections and returns one ordinary fwmd document for the viewer and the checks.
import type { Block, Finding, FwmdDocument, HeadingBlock, ParseOptions, Project } from "./model.ts";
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
  /** Zero-based source line of the record's opening `---`. */
  line: number;
  /** The source line each line of `title` (its first), `description` and `discussion` came from. */
  titleLine: number | undefined;
  descriptionLines: number[];
  discussionLines: number[];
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

/** A custom-style div with no style: what older Motif exports wrapped a fenced block in. */
const EMPTY_WRAPPER = /^:{3,}[ \t]*\{custom-style=(?:""|'')\}[ \t]*$/;

/**
 * Drops the lines of every empty custom-style wrapper (its opening line and its closing fence), keeping what is
 * inside it. Without a style the wrapper carries nothing, and a styled div cannot hold a fenced block, so it
 * would hide the block it was written around (#246).
 */
function unwrapEmptyStyle(lines: string[], at: number[]): { lines: string[]; at: number[] } {
  const out: string[] = [];
  const outAt: number[] = [];
  const open: boolean[] = [];
  let fenced = false;
  lines.forEach((l, k) => {
    if (codeFence(l)) fenced = !fenced;
    else if (!fenced) {
      if (EMPTY_WRAPPER.test(l)) {
        open.push(true);
        return;
      }
      if (opener(l)) open.push(false);
      else if (closer(l) && open.length > 0 && open.pop()) return;
    }
    out.push(l);
    outAt.push(at[k] as number);
  });
  return { lines: out, at: outAt };
}

/** The lines of a field between its blank edges, as one value, with the source line of each. */
function fieldValue(lines: string[], at: number[]): { value: string; lines: number[] } {
  const u = unwrapEmptyStyle(lines, at);
  let a = 0;
  let b = u.lines.length;
  while (a < b && (u.lines[a] as string).trim() === "") a++;
  while (b > a && (u.lines[b - 1] as string).trim() === "") b--;
  return { value: u.lines.slice(a, b).join("\n").trim(), lines: u.at.slice(a, b) };
}

/** Something in an export the reader does not show: the line it starts on (zero-based) and what it is. */
export interface Dropped {
  id: "fwmd.export.ignored-text" | "fwmd.export.ignored-field";
  line: number;
  message: string;
}

/** Splits an export into its sections. Text between sections' fields is ignored (`readGuide` reports it). */
export function splitGuideExport(text: string): GuideExportSection[] {
  return scan(text).sections;
}

function scan(text: string): { sections: GuideExportSection[]; dropped: Dropped[] } {
  const lines = clean(text);
  const sections: GuideExportSection[] = [];
  const dropped: Dropped[] = [];
  // One entry per run of stray lines, not per line.
  let strayAt = -2;
  const stray = (line: number, where: string) => {
    if (line !== strayAt + 1)
      dropped.push({
        id: "fwmd.export.ignored-text",
        line,
        message: `Text ${where} is not shown: only the title, description and discussion fields are read.`,
      });
    strayAt = line;
  };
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
      line: i,
      titleLine: undefined,
      descriptionLines: [],
      discussionLines: [],
    };
    i = h.end + 1;
    // The next record's front matter ends this one.
    const nextRecord = () => RULE.test(lines[i] ?? "") && header(lines, i) !== null;
    while (i < lines.length && !nextRecord()) {
      const f = FIELD.exec(lines[i] ?? "");
      if (!f) {
        if ((lines[i] ?? "").trim() !== "") stray(i, `between the fields of ${s.record}`);
        i++;
        continue;
      }
      const fieldLine = i;
      // A field closes at its matching bare fence; divs nest, and fenced code is text.
      let depth = 1;
      let fenced = false;
      const body: string[] = [];
      const bodyAt: number[] = [];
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
        bodyAt.push(i);
      }
      if (closed) i++;
      else s.unclosed = true;
      const key = f[1] as string;
      const { value, lines: valueAt } = fieldValue(body, bodyAt);
      // The first field of a name wins: later ones are other writing systems' alternatives.
      if (key === "title" && !s.title) {
        s.title = value;
        s.titleLine = valueAt[0];
      } else if (key === "description" && !s.description) {
        s.description = value;
        s.descriptionLines = valueAt;
      } else if (key === "discussion" && !s.discussion) {
        s.discussion = value;
        s.discussionLines = valueAt;
      } else if (value !== "") {
        const known = key === "title" || key === "description" || key === "discussion";
        dropped.push({
          id: "fwmd.export.ignored-field",
          line: fieldLine,
          message: known
            ? `A second ${key} field of ${s.record} is not shown (the first is).`
            : `The ${key} field of ${s.record} is not shown: only title, description and discussion are read.`,
        });
      }
    }
    sections.push(s);
  }
  return { sections, dropped };
}

const heading = (s: GuideExportSection) =>
  s.title.replace(/\s+/g, " ").trim() || s.record.split("/").pop() || s.record || "Section";

const q = (v: string) => `"${v.replace(/[\\"]/g, "\\$&")}"`;

/** The front matter an export is read under: the project's writing systems, so `.v` runs get its vernacular and font. */
function exportFrontMatter(project: Project | undefined): string[] {
  if (!project) return ["---", "fwmd: 1", "---"];
  const tag = (id: string) => project.writingSystems[id]?.lang ?? id;
  const lines = [
    "---",
    "fwmd: 1",
    `vernacular: ${q(tag(project.vernacular))}`,
    `analysis: ${q(tag(project.analysis))}`,
    "writing-systems:",
  ];
  for (const ws of Object.values(project.writingSystems))
    lines.push(`  ${q(ws.lang)}:`, `    font: ${q(ws.font)}`, `    direction: ${ws.dir}`);
  lines.push("---");
  return lines;
}

interface Converted {
  text: string;
  sections: { offset: number; s: GuideExportSection }[];
  /** What the conversion left out, as findings on the export's own lines. */
  dropped: Finding[];
  /** The source line of each line of `text`. */
  lineMap: number[];
}

function convert(text: string, project?: Project): Converted {
  const { sections: found, dropped } = scan(text);
  const lines: string[] = [];
  const lineMap: number[] = [];
  let offset = 0;
  const emit = (line: string, source: number) => {
    lines.push(line);
    lineMap.push(source);
    offset += line.length + 1;
  };
  for (const l of exportFrontMatter(project)) emit(l, 0);
  emit("", 0);
  const at: { offset: number; s: GuideExportSection }[] = [];
  for (const s of found) {
    at.push({ offset, s });
    const own = s.titleLine ?? s.line;
    // Level 1, so the discussion's own headings (levels 2 and 3) nest below it.
    emit(`# ${heading(s)}`, own);
    emit("", own);
    for (const [value, source] of [
      [s.description, s.descriptionLines],
      [s.discussion, s.discussionLines],
    ] as const) {
      if (!value) continue;
      for (const [k, l] of value.split("\n").entries()) emit(l, source[k] ?? own);
      emit("", source[source.length - 1] ?? own);
    }
  }
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
    lineMap.pop();
  }
  const droppedFindings: Finding[] = dropped.map((d) => ({
    id: d.id,
    severity: "warning",
    message: d.message,
    range: { start: { line: d.line, character: 0 }, end: { line: d.line, character: 0 } },
  }));
  return { text: `${lines.join("\n")}\n`, sections: at, dropped: droppedFindings, lineMap };
}

/** One document text for the whole export: a level-1 heading per section, then its description and discussion. */
export function guideExportToDocument(text: string): string {
  return convert(text).text;
}

function readExport(
  text: string,
  options: ParseOptions,
): { document: FwmdDocument; text: string; lineMap: number[]; dropped: Finding[] } {
  const { text: body, sections, lineMap, dropped } = convert(text, options.project);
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
  return { document: doc, text: body, lineMap, dropped };
}

/**
 * Reads a whole export as one document. Each section's heading carries its `guid`, `parent` and `position`, so
 * `#guid-` links resolve; a field left open at the next record is a finding, and so is text it leaves out (stray
 * text, a field that is not title, description or discussion, a second title). Positions (findings, block ranges)
 * are in the converted text, except the left-out findings, which are on the export's lines; `readGuide` gives
 * them all back in the export's own lines.
 */
export function parseGuideExport(text: string, options: ParseOptions = {}): FwmdDocument {
  const { document, dropped } = readExport(text, options);
  document.findings.push(...dropped);
  return document;
}

export interface GuideRead {
  document: FwmdDocument;
  /** The text the document's block `range`s are offsets into: the input itself, or an export converted to one document. */
  text: string;
  /** True when the input was a whole-Guide export (record files), read through its conversion. */
  isExport: boolean;
  /** The zero-based line of the input a line of `text` came from; the same line for a document. */
  sourceLine(line: number): number;
}

export interface ReadGuideOptions extends ParseOptions {
  /**
   * The writing systems an export is read under, since a record file has none of its own. Ignored for a
   * document, whose own front matter and `project` decide.
   */
  exportProject?: Project;
}

/**
 * The one way to read a Guide file, whatever form it is in: an ordinary document (a working copy) or a whole-Guide
 * export (`record:` front matter, `::: {field=...}` divs). The editor's diagnostics, checks and formatter and the
 * preview all call this, so what the preview shows is what the editor checks. Every finding's lines are the input's
 * own lines.
 */
export function readGuide(text: string, options: ReadGuideOptions = {}): GuideRead {
  const { exportProject, ...parseOptions } = options;
  if (!isGuideExport(text)) {
    return { document: parse(text, parseOptions), text, isExport: false, sourceLine: (l) => l };
  }
  const read = readExport(text, {
    ...parseOptions,
    ...(exportProject && { project: exportProject }),
  });
  const last = read.lineMap.length - 1;
  const sourceLine = (line: number) => read.lineMap[Math.min(Math.max(line, 0), last)] ?? 0;
  for (const f of read.document.findings) {
    f.range.start.line = sourceLine(f.range.start.line);
    f.range.end.line = sourceLine(f.range.end.line);
  }
  // What the conversion left out is not in the converted text: its findings are already on the export's lines.
  read.document.findings.push(...read.dropped);
  return { document: read.document, text: read.text, isExport: true, sourceLine };
}

// YAML front matter of an fwmd file: `fwmd`, `analysis`, `vernacular` and `writingSystems` only.
import { LineIndex } from "./chars.ts";
import type { FrontMatter, WritingSystem } from "./model.ts";

export const CURRENT_VERSION = 1;

export interface FrontMatterProblem {
  id: "fwmd.syntax.malformed-attribute" | "fwmd.version.unsupported" | "fwmd.record.record-file";
  message: string;
  start: number;
  end: number;
}

export interface FrontMatterResult {
  /** Offset where the body starts (after the closing line). */
  bodyStart: number;
  /** Null when the front matter is absent or is some other YAML. */
  frontMatter: FrontMatter | null;
  problems: FrontMatterProblem[];
  /** Source offsets of the `analysis:` and `vernacular:` lines. */
  keyLines: {
    analysis?: { start: number; end: number };
    vernacular?: { start: number; end: number };
  };
  /** True when a newer version or a record file means nothing is read. */
  refused: boolean;
}

function unquote(raw: string): string | null {
  const v = raw.trim();
  if (v.startsWith('"')) {
    if (!v.endsWith('"') || v.length < 2) return null;
    return v.slice(1, -1).replace(/\\(["\\])/g, "$1");
  }
  if (v.startsWith("'")) {
    if (!v.endsWith("'") || v.length < 2) return null;
    return v.slice(1, -1).replace(/''/g, "'");
  }
  if (v.startsWith("[") || v.startsWith("{")) return null;
  return v;
}

export function parseFrontMatter(text: string): FrontMatterResult {
  const none: FrontMatterResult = {
    bodyStart: 0,
    frontMatter: null,
    problems: [],
    keyLines: {},
    refused: false,
  };
  if (!/^---[ \t]*(\n|$)/.test(text)) return none;
  const lines = text.split("\n");
  let close = -1;
  for (let i = 1; i < lines.length; i++) {
    if (/^(---|\.\.\.)[ \t]*$/.test(lines[i] ?? "")) {
      close = i;
      break;
    }
  }
  if (close < 0) return none;
  const index = new LineIndex(text);
  const lineStart = (n: number) => index.starts[n] ?? text.length;
  const lineEnd = (n: number) => lineStart(n) + (lines[n]?.length ?? 0);
  const bodyStart = Math.min(text.length, lineStart(close + 1));

  const problems: FrontMatterProblem[] = [];
  const problem = (id: FrontMatterProblem["id"], n: number, message: string) =>
    problems.push({ id, message, start: lineStart(n), end: lineEnd(n) });

  let version: number | null = null;
  let analysis: string | undefined;
  let vernacular: string | undefined;
  const writingSystems: Record<string, WritingSystem> = {};
  let hasFwmd = false;
  let record = false;
  const keyLines: FrontMatterResult["keyLines"] = {};
  let section: string | null = null;
  let currentWs: string | null = null;

  for (let n = 1; n < close; n++) {
    const line = lines[n] ?? "";
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    if (/^\t/.test(line) || /^ *\t/.test(line)) {
      problem("fwmd.syntax.malformed-attribute", n, "A tab in the front matter's indentation.");
      continue;
    }
    const flow = /^\{.*[{,]\s*(record\s*:[^,]*)/.exec(line);
    if (flow) {
      const at = line.indexOf(flow[1] ?? "");
      problems.push({
        id: "fwmd.record.record-file",
        message: "A record file is not read as a document.",
        start: lineStart(n) + at,
        end: lineStart(n) + at + (flow[1] ?? "").trimEnd().length,
      });
      record = true;
      continue;
    }
    const top = /^(?:"(record)"|'(record)'|([A-Za-z_][\w-]*)):(.*)$/.exec(line);
    if (top) {
      const key = top[1] ?? top[2] ?? top[3] ?? "";
      const raw = top[4] ?? "";
      section = null;
      currentWs = null;
      if (key === "fwmd") {
        hasFwmd = true;
        const v = raw.trim();
        if (/^\d+$/.test(v)) version = Number.parseInt(v, 10);
        else problem("fwmd.syntax.malformed-attribute", n, "`fwmd` is not a whole number.");
      } else if (key === "analysis" || key === "vernacular") {
        const v = unquote(raw);
        if (v === null || v === "") {
          problem(
            "fwmd.syntax.malformed-attribute",
            n,
            `\`${key}\` must be one writing-system id.`,
          );
        } else if (key === "analysis") {
          analysis = v;
          keyLines.analysis = { start: lineStart(n), end: lineEnd(n) };
        } else {
          vernacular = v;
          keyLines.vernacular = { start: lineStart(n), end: lineEnd(n) };
        }
      } else if (key === "writingSystems") section = key;
      else if (key === "record") {
        record = true;
        problem("fwmd.record.record-file", n, "A record file is not read as a document.");
      }
      continue;
    }
    if (section === "writingSystems") {
      const wsHead = /^ {1,4}([^\s:][^:]*):\s*$/.exec(line);
      if (wsHead && !/^ {5,}/.test(line)) {
        currentWs = (wsHead[1] ?? "").replace(/^["']|["']$/g, "");
        writingSystems[currentWs] = { lang: currentWs, dir: "ltr", font: "" };
        continue;
      }
      const field = /^\s+(lang|dir|font):(.*)$/.exec(line);
      if (field && currentWs) {
        const v = unquote(field[2] ?? "");
        const ws = writingSystems[currentWs];
        if (v !== null && ws) {
          if (field[1] === "dir") ws.dir = v === "rtl" ? "rtl" : "ltr";
          else if (field[1] === "lang") ws.lang = v;
          else ws.font = v;
        }
      }
    }
  }

  if (record) return { bodyStart, frontMatter: null, problems, keyLines, refused: true };
  if (!hasFwmd) return { bodyStart, frontMatter: null, problems: [], keyLines, refused: false };
  if (version !== null && version > CURRENT_VERSION) {
    const n = lines.findIndex((l, i) => i > 0 && i < close && /^fwmd:/.test(l));
    problems.length = 0;
    problem(
      "fwmd.version.unsupported",
      n,
      `fwmd ${version} is newer than this reader (${CURRENT_VERSION}).`,
    );
    return { bodyStart, frontMatter: null, problems, keyLines, refused: true };
  }
  const frontMatter: FrontMatter = { fwmd: version ?? CURRENT_VERSION, writingSystems };
  if (analysis !== undefined) frontMatter.analysis = analysis;
  if (vernacular !== undefined) frontMatter.vernacular = vernacular;
  return { bodyStart, frontMatter, problems, keyLines, refused: false };
}

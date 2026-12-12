// Outline, breadcrumbs, Go to Symbol and folding for a Guide file (#251). One pass over the lines, no `vscode` import,
// so it is unit-tested. It reads lines rather than the parsed model so a whole-Guide export (record files, which
// `parse` refuses) gets the same outline as a working copy; the structure it reads is the one `splitGuideExport` and
// `parse` read: front matter, `:::` divs, code fences, `#` headings and `record:` headers.

export type SymbolKind = "part" | "section" | "heading" | "query";

export interface OutlineSymbol {
  /** What the editor shows: for a record section the id and title (`GDR-2 Nasal assimilation`). */
  name: string;
  detail: string;
  kind: SymbolKind;
  /** Zero-based first line (the heading, the `---` of a record header, or the fence). */
  line: number;
  /** Zero-based last line of the symbol, trailing blank lines left out. */
  endLine: number;
  /** Length of the last line, for the range's end. */
  endCharacter: number;
  /** Length of the first line, for the selection range. */
  lineLength: number;
  children: OutlineSymbol[];
}

export interface FoldRange {
  start: number;
  end: number;
  /** Front matter folds as a region; the rest are plain. */
  region?: true;
}

export interface GuideOutline {
  symbols: OutlineSymbol[];
  folds: FoldRange[];
}

const RULE = /^---[ \t]*$/;
const END = /^(---|\.\.\.)[ \t]*$/;
const FENCE = /^(`{3,}|~{3,})(.*)$/;
const DIV_OPEN = /^:{3,}[ \t]*[^:\s]/;
const DIV_CLOSE = /^:{3,}[ \t]*$/;
const FIELD = /^:{3,}[ \t]*\{field=([A-Za-z]+)/;
const HEADING = /^(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
/** A header is only looked for this far down: a record header is a few keys long. */
const HEADER_LINES = 40;

/** Heading and title text as a person reads it: `[x]{.v}` and `[x](url)` are `x`, a trailing `{...}` group is dropped. */
export function plainText(s: string): string {
  return s
    .replace(/\[([^\]]*)\]\{[^}]*\}/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[ \t]*\{[^}]*\}[ \t]*$/, "")
    .replace(/\\([[\]{}()*_#\\])/g, "$1")
    .trim();
}

/** The front matter that opens at `i`: its closing line and keys, or undefined when it never closes in reach. */
function header(
  lines: readonly string[],
  i: number,
): { end: number; keys: Map<string, string> } | undefined {
  if (!RULE.test(lines[i] ?? "")) return undefined;
  const keys = new Map<string, string>();
  for (let j = i + 1; j < lines.length && j <= i + HEADER_LINES; j++) {
    const l = lines[j] ?? "";
    if (END.test(l)) return { end: j, keys };
    const kv = /^"?([A-Za-z]+)"?:[ \t]*"?(.*?)"?[ \t]*$/.exec(l);
    if (kv) keys.set(kv[1] as string, kv[2] as string);
  }
  return undefined;
}

interface Div {
  line: number;
  end?: number;
}

interface Section {
  line: number;
  id: string;
  guid: string;
  parent: string;
  title: string;
  /** The `{field=title}` div being read. */
  readingTitle: boolean;
}

interface Heading {
  line: number;
  level: number;
  text: string;
  /** The innermost div it sits in, which ends it when it closes. */
  div: Div | undefined;
  section: Section | undefined;
}

interface Query {
  line: number;
  end: number;
  name: string;
}

/** The base64url of a GUID's bytes in order: how a record's `parent:` names its part. */
function parentKey(guid: string): string {
  const hex = guid.replace(/-/g, "");
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) return "";
  return Buffer.from(hex, "hex").toString("base64url");
}

export function guideOutline(text: string): GuideOutline {
  const lines = text.split(/\r?\n/);
  const folds: FoldRange[] = [];
  const divs: Div[] = [];
  const sections: Section[] = [];
  const headings: Heading[] = [];
  const queries: Query[] = [];

  let section: Section | undefined;
  let fence:
    | { char: string; length: number; line: number; info: string; body: string[] }
    | undefined;

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i] as string;

    if (fence) {
      const close = new RegExp(`^${fence.char === "`" ? "`" : "~"}{${fence.length},}[ \\t]*$`);
      if (close.test(l)) {
        if (i > fence.line) folds.push({ start: fence.line, end: i });
        if (fence.info === "motif-query") {
          const value = (key: string) =>
            fence?.body
              .map((b) => new RegExp(`^${key}:[ \\t]*(.*?)[ \\t]*$`).exec(b)?.[1])
              .find(Boolean);
          queries.push({
            line: fence.line,
            end: i,
            name: plainText(value("title") ?? value("id") ?? "query"),
          });
        }
        fence = undefined;
      } else fence.body.push(l);
      continue;
    }

    const f = FENCE.exec(l);
    if (f) {
      const marker = f[1] as string;
      // A backtick fence's info string has no backtick (otherwise it is inline code, not a fence).
      if (!(marker[0] === "`" && (f[2] as string).includes("`"))) {
        fence = {
          char: marker[0] as string,
          length: marker.length,
          line: i,
          info: (f[2] as string).trim().split(/\s+/)[0] ?? "",
          body: [],
        };
        continue;
      }
    }

    if (RULE.test(l)) {
      const h = header(lines, i);
      // The file's own front matter, or a record header of a whole-Guide export; any other `---` is a rule.
      if (h && (i === 0 || h.keys.has("record"))) {
        const record = h.keys.get("record");
        if (record !== undefined) {
          section = {
            line: i,
            id: record.split("/").filter(Boolean).pop() ?? record,
            guid: h.keys.get("guid") ?? "",
            parent: h.keys.get("parent") ?? "",
            title: "",
            readingTitle: false,
          };
          sections.push(section);
          // A div left open in the last section does not run on into this one.
          divs.length = 0;
        } else if (h.end > i) folds.push({ start: i, end: h.end, region: true });
        i = h.end;
        continue;
      }
    }

    if (DIV_CLOSE.test(l)) {
      const d = divs.pop();
      if (d) {
        d.end = i;
        if (i > d.line) folds.push({ start: d.line, end: i });
        if (section?.readingTitle && divs.length === 0) section.readingTitle = false;
      }
      continue;
    }
    if (DIV_OPEN.test(l)) {
      divs.push({ line: i });
      const field = FIELD.exec(l);
      if (section && field?.[1] === "title") section.readingTitle = true;
      continue;
    }

    if (section?.readingTitle) {
      if (l.trim() !== "" && section.title === "") section.title = plainText(l);
      continue;
    }

    const m = HEADING.exec(l);
    if (m) {
      headings.push({
        line: i,
        level: (m[1] as string).length,
        text: plainText(m[2] as string),
        div: divs[divs.length - 1],
        section,
      });
    }
  }

  const last = lines.length - 1;
  /** `to` pulled back over blank lines to the last line with text, never above `from`. */
  const trimmed = (from: number, to: number): number => {
    let e = Math.max(from, Math.min(to, last));
    while (e > from && (lines[e] ?? "").trim() === "") e--;
    return e;
  };
  const symbol = (
    kind: SymbolKind,
    name: string,
    detail: string,
    line: number,
    end: number,
  ): OutlineSymbol => {
    const e = trimmed(line, end);
    return {
      name: name || "(untitled)",
      detail,
      kind,
      line,
      endLine: e,
      endCharacter: (lines[e] ?? "").length,
      lineLength: (lines[line] ?? "").length,
      children: [],
    };
  };
  const grow = (p: OutlineSymbol, c: OutlineSymbol) => {
    if (c.endLine > p.endLine) {
      p.endLine = c.endLine;
      p.endCharacter = c.endCharacter;
    }
  };

  const root: OutlineSymbol[] = [];
  const isRecord = sections.length > 0;

  // Record sections: a section lists its parent by `parent:`, the base64url of the parent's `guid:`; one whose parent
  // is not in the file (or has none) is a part. A parent's range covers its sections.
  const bySection = new Map<Section, OutlineSymbol>();
  const byKey = new Map<string, Section>();
  for (const s of sections) {
    const own = parentKey(s.guid);
    if (own) byKey.set(own, s);
  }
  const parentOf = (s: Section): Section | undefined => {
    const p = s.parent === "" ? undefined : byKey.get(s.parent);
    return p === s ? undefined : p;
  };
  for (const [k, s] of sections.entries()) {
    const part = parentOf(s) === undefined;
    const end = sections[k + 1] ? (sections[k + 1] as Section).line - 1 : last;
    bySection.set(
      s,
      symbol(
        part ? "part" : "section",
        s.title ? `${s.id} ${s.title}` : s.id,
        part ? "part" : "section",
        s.line,
        end,
      ),
    );
  }
  // Later sections first, so a section's own growth is in place before it grows its parent.
  for (const s of sections.toReversed()) {
    const sym = bySection.get(s) as OutlineSymbol;
    const p = parentOf(s);
    const parent = p && bySection.get(p);
    if (parent) {
      parent.children.push(sym);
      grow(parent, sym);
    } else root.push(sym);
  }

  // A heading ends before the next one at its level or above in the same section, and where the div it sits in closes.
  const nextAt = new Map<Heading, number>();
  const open = new Map<Section | undefined, Heading[]>();
  for (const h of headings) {
    const stack = open.get(h.section) ?? [];
    open.set(h.section, stack);
    while (stack.length > 0 && (stack[stack.length - 1] as Heading).level >= h.level)
      nextAt.set(stack.pop() as Heading, h.line - 1);
    stack.push(h);
  }
  const ownEnd = new Map(
    sections.map((s, k) => [s, sections[k + 1] ? (sections[k + 1] as Section).line - 1 : last]),
  );
  const endOf = (h: Heading): number => {
    const base = (h.section && ownEnd.get(h.section)) ?? last;
    const divEnd = h.div?.end !== undefined ? h.div.end - 1 : base;
    return Math.min(base, divEnd, nextAt.get(h) ?? base);
  };

  // Headings and queries go under the section that holds them, nested by level and by range.
  const stacks = new Map<Section | undefined, { level: number; sym: OutlineSymbol }[]>();
  const place = (owner: Section | undefined, sym: OutlineSymbol, level: number, nest: boolean) => {
    const stack = stacks.get(owner) ?? [];
    stacks.set(owner, stack);
    while (stack.length > 0) {
      const top = stack[stack.length - 1] as { level: number; sym: OutlineSymbol };
      if (top.level >= level || top.sym.endLine < sym.line) stack.pop();
      else break;
    }
    const parent = stack[stack.length - 1]?.sym ?? (owner ? bySection.get(owner) : undefined);
    (parent ? parent.children : root).push(sym);
    if (nest) stack.push({ level, sym });
  };
  const sectionAt = (line: number): Section | undefined => {
    let found: Section | undefined;
    for (const s of sections) if (s.line < line) found = s;
    return found;
  };
  const entries: ({ at: number; h: Heading } | { at: number; q: Query })[] = [
    ...headings.map((h) => ({ at: h.line, h })),
    ...queries.map((q) => ({ at: q.line, q })),
  ].sort((a, b) => a.at - b.at);
  for (const e of entries) {
    if ("q" in e) {
      place(
        sectionAt(e.q.line),
        symbol("query", `motif-query: ${e.q.name}`, "query", e.q.line, e.q.end),
        Number.POSITIVE_INFINITY,
        false,
      );
      continue;
    }
    const h = e.h;
    // In a record file the headings are inside a section; in a working copy `#` is a part and `##` a section, as
    // `guideText` writes them.
    const kind: SymbolKind = isRecord
      ? "heading"
      : h.level === 1
        ? "part"
        : h.level === 2
          ? "section"
          : "heading";
    place(
      h.section,
      symbol(kind, h.text, kind === "heading" ? "" : kind, h.line, endOf(h)),
      h.level,
      true,
    );
  }

  const sortAll = (list: OutlineSymbol[]) => {
    list.sort((a, b) => a.line - b.line);
    for (const s of list) sortAll(s.children);
  };
  sortAll(root);

  // Folds: every part, section and heading, as its symbol covers it.
  const walk = (list: readonly OutlineSymbol[]) => {
    for (const s of list) {
      if (s.kind !== "query" && s.endLine > s.line) folds.push({ start: s.line, end: s.endLine });
      walk(s.children);
    }
  };
  walk(root);

  // One fold per start line, the longest: a fence or div that starts where a heading does never doubles it.
  folds.sort((a, b) => a.start - b.start || b.end - a.end);
  const out: FoldRange[] = [];
  for (const f of folds) if (out[out.length - 1]?.start !== f.start) out.push(f);
  return { symbols: root, folds: out };
}

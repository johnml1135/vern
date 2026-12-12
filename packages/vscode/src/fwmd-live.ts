// Spike (#237, prototype A): where an `.fw.md` file's markup is shown rendered and where it stays raw, for the
// decorations mechanism. Pure over the text (no `vscode` import). The host draws each `Item` with a
// TextEditorDecorationType and drops every item whose unit (`first`..`last` line) holds a cursor line.

/** Columns are UTF-16 code units in the line; `last` is inclusive. */
export interface Span {
  line: number;
  start: number;
  end: number;
}

/** Items of one block (front matter, a fence, an interlinear example) are shown or raw together; `first === last` for inline marks. */
interface Unit {
  first: number;
  last: number;
}

export type Item = Span & Unit;

/** A span with text drawn before or after it (labels, bullets, fence summaries, column padding). */
export interface Injected extends Item {
  text: string;
  /** Padding in `ch` for a label column. */
  width?: number;
}

export interface LiveMarks {
  /** Syntax that is not drawn off the cursor line: `[`, `]{.v}`, `**`, `## `, fence lines. */
  hide: Item[];
  /** Whole lines drawn quietly: front matter, a fence's body, a closing `:::`. */
  dim: Item[];
  /** The text inside `[x]{.v}` and other writing-system spans. */
  vernacular: Item[];
  bold: Item[];
  italic: Item[];
  /** Heading text per level (1..3, deeper levels are 3). */
  heading: [Item[], Item[], Item[]];
  /** Text drawn before a hidden span: a field fence's name, a bullet, an interlinear label, a fence summary. */
  before: Injected[];
  /** Padding drawn after a token so interlinear columns line up. */
  pad: Injected[];
  /** Text drawn after the opening line of a `motif-query` fence. */
  after: Injected[];
}

const emptyMarks = (): LiveMarks => ({
  hide: [],
  dim: [],
  vernacular: [],
  bold: [],
  italic: [],
  heading: [[], [], []],
  before: [],
  pad: [],
  after: [],
});

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** Display width in grapheme clusters; the prototype assumes one cell each. */
export const cells = (s: string): number => {
  let n = 0;
  for (const _ of graphemes.segment(s)) n++;
  return n;
};

const INLINE = /\[([^\]\n]*)\]\{([^}\n]*)\}|\*\*([^*\n]+)\*\*/g;
const INTERLINEAR_LABEL = /^(word|morphemes|gloss|translation):[ \t]*/;
const LABEL_TEXT: Record<string, string> = {
  word: "word",
  morphemes: "morph",
  gloss: "gloss",
  translation: "free",
};
export const LABEL_WIDTH = 7;

const unit = (first: number, last: number): Unit => ({ first, last });

/** `[text]{attrs}` and `**text**` on one line; attributes this prototype does not know stay raw. */
function inline(line: string, n: number, out: LiveMarks, from = 0, to = line.length): void {
  const u = unit(n, n);
  INLINE.lastIndex = from;
  for (let m = INLINE.exec(line); m && m.index < to; m = INLINE.exec(line)) {
    const start = m.index;
    const end = start + m[0].length;
    if (m[3] !== undefined) {
      out.hide.push({ line: n, start, end: start + 2, ...u });
      out.bold.push({ line: n, start: start + 2, end: end - 2, ...u });
      out.hide.push({ line: n, start: end - 2, end, ...u });
      continue;
    }
    const inner = m[1] ?? "";
    const attrs = (m[2] ?? "").trim().split(/\s+/);
    const vern = attrs.includes(".v") || attrs.some((a) => a.startsWith("ws="));
    const bold = attrs.includes("bold=on");
    const italic = attrs.includes("italic=on");
    if (!vern && !bold && !italic) continue;
    const innerStart = start + 1;
    const innerEnd = innerStart + inner.length;
    out.hide.push({ line: n, start, end: innerStart, ...u });
    out.hide.push({ line: n, start: innerEnd, end, ...u });
    if (vern) out.vernacular.push({ line: n, start: innerStart, end: innerEnd, ...u });
    if (bold) out.bold.push({ line: n, start: innerStart, end: innerEnd, ...u });
    if (italic) out.italic.push({ line: n, start: innerStart, end: innerEnd, ...u });
  }
}

/** Whitespace tokens of `line.slice(from, to)` with their columns. */
function tokensOf(
  line: string,
  from: number,
  to: number,
): { start: number; end: number; text: string }[] {
  const out: { start: number; end: number; text: string }[] = [];
  const re = /\S+/g;
  const seg = line.slice(from, to);
  for (let m = re.exec(seg); m; m = re.exec(seg))
    out.push({ start: from + m.index, end: from + m.index + m[0].length, text: m[0] });
  return out;
}

/** The inside of a whole-line `[x]{.v}` wrapper, or the line after its label when it has none. */
function bodyOf(line: string, from: number): { from: number; to: number } {
  const m = /^\[(.*)\]\{[^}]*\}[ \t]*$/.exec(line.slice(from));
  return m ? { from: from + 1, to: from + 1 + (m[1] ?? "").length } : { from, to: line.length };
}

function interlinear(lines: string[], first: number, last: number, out: LiveMarks): void {
  const u = unit(first, last);
  out.hide.push({ line: first, start: 0, end: (lines[first] ?? "").length, ...u });
  out.hide.push({ line: last, start: 0, end: (lines[last] ?? "").length, ...u });
  const rows: {
    n: number;
    label: string;
    toks: ReturnType<typeof tokensOf>;
    body: { from: number; to: number };
  }[] = [];
  for (let n = first + 1; n < last; n++) {
    const line = lines[n] ?? "";
    const m = INTERLINEAR_LABEL.exec(line);
    if (!m) continue;
    const label = m[1] ?? "";
    out.hide.push({ line: n, start: 0, end: m[0].length, ...u });
    out.before.push({
      line: n,
      start: 0,
      end: m[0].length,
      text: LABEL_TEXT[label] ?? label,
      width: LABEL_WIDTH,
      ...u,
    });
    const body = bodyOf(line, m[0].length);
    if (body.from > m[0].length)
      out.hide.push({ line: n, start: m[0].length, end: body.from, ...u });
    if (body.to < line.length) out.hide.push({ line: n, start: body.to, end: line.length, ...u });
    if (label === "translation") out.italic.push({ line: n, start: body.from, end: body.to, ...u });
    else out.vernacular.push({ line: n, start: body.from, end: body.to, ...u });
    rows.push({
      n,
      label,
      toks: label === "translation" ? [] : tokensOf(line, body.from, body.to),
      body,
    });
  }
  const columns = Math.max(0, ...rows.map((r) => r.toks.length));
  for (let c = 0; c < columns; c++) {
    const width = Math.max(...rows.map((r) => cells(r.toks[c]?.text ?? "")));
    for (const r of rows) {
      const t = r.toks[c];
      if (!t) continue;
      const pad = width - cells(t.text);
      if (pad > 0)
        out.pad.push({ line: r.n, start: t.start, end: t.end, text: "", width: pad, ...u });
    }
  }
}

/** Reads a whole document. One pass; no allocation per character. */
export function scanLive(text: string): LiveMarks {
  const out = emptyMarks();
  const lines = text.split(/\r\n|\n|\r/);
  let n = 0;
  /** Open `:::` divs; a field fence is drawn as a label, other divs dim their fence lines. */
  for (; n < lines.length; n++) {
    const line = lines[n] ?? "";
    // Front matter opens a file and each section of a whole-Guide export: `---` then `fwmd:`.
    if (line.trim() === "---" && /^fwmd:/.test(lines[n + 1] ?? "")) {
      let close = n + 1;
      while (close < lines.length && (lines[close] ?? "").trim() !== "---") close++;
      if (close < lines.length) {
        for (let i = n; i <= close; i++)
          out.dim.push({ line: i, start: 0, end: (lines[i] ?? "").length, ...unit(n, close) });
        n = close;
        continue;
      }
    }
    const code = /^```\s*(motif-query|motif-claim|motif-show)\s*$/.exec(line);
    if (code) {
      let close = n + 1;
      while (close < lines.length && !/^```\s*$/.test(lines[close] ?? "")) close++;
      const last = Math.min(close, lines.length - 1);
      const u = unit(n, last);
      const title = (lines.slice(n + 1, last).find((l) => /^title:/.test(l)) ?? "").replace(
        /^title:\s*/,
        "",
      );
      const body = last - n - 1;
      out.hide.push({ line: n, start: 0, end: line.length, ...u });
      out.before.push({
        line: n,
        start: 0,
        end: line.length,
        text: `${code[1]}: ${title || "(untitled)"}`,
        ...u,
      });
      out.after.push({
        line: n,
        start: 0,
        end: line.length,
        text: `  ${body} lines, not run here`,
        ...u,
      });
      for (let i = n + 1; i <= last; i++)
        out.dim.push({ line: i, start: 0, end: (lines[i] ?? "").length, ...u });
      n = last;
      continue;
    }
    const div = /^:::+\s*(?:\{([^}]*)\})?\s*$/.exec(line);
    if (div) {
      const attrs = div[1] ?? "";
      if (/(^|\s)\.interlinear(\s|$)/.test(attrs)) {
        let close = n + 1;
        while (close < lines.length && !/^:::+\s*$/.test(lines[close] ?? "")) close++;
        interlinear(lines, n, Math.min(close, lines.length - 1), out);
        n = Math.min(close, lines.length - 1);
        continue;
      }
      const u = unit(n, n);
      const field = /field=(\w+)/.exec(attrs);
      if (field) {
        out.hide.push({ line: n, start: 0, end: line.length, ...u });
        out.before.push({
          line: n,
          start: 0,
          end: line.length,
          text: (field[1] ?? "").toUpperCase(),
          ...u,
        });
      } else {
        out.dim.push({ line: n, start: 0, end: line.length, ...u });
      }
      continue;
    }
    const u = unit(n, n);
    const head = /^(#{1,6})([ \t]+)(.*)$/.exec(line);
    if (head) {
      const marker = (head[1] ?? "").length + (head[2] ?? "").length;
      const level = Math.min((head[1] ?? "").length, 3) - 1;
      out.hide.push({ line: n, start: 0, end: marker, ...u });
      out.heading[level]?.push({ line: n, start: marker, end: line.length, ...u });
      inline(line, n, out, marker);
      continue;
    }
    const item = /^(\s*)([-*+]|\d+\.)[ \t]+/.exec(line);
    if (item) {
      const start = (item[1] ?? "").length;
      out.hide.push({ line: n, start, end: item[0].length, ...u });
      out.before.push({
        line: n,
        start,
        end: item[0].length,
        text: item[2]?.endsWith(".") ? item[2] : "•",
        ...u,
      });
      inline(line, n, out, item[0].length);
      continue;
    }
    if (line.includes("[") || line.includes("**")) inline(line, n, out);
  }
  return out;
}

/** Lines of every selection, both ends included. */
export function cursorLines(selections: readonly { start: number; end: number }[]): Set<number> {
  const s = new Set<number>();
  for (const sel of selections) for (let i = sel.start; i <= sel.end; i++) s.add(i);
  return s;
}

/** True when no cursor line is inside the item's unit. */
export function rendered(item: Unit, cursor: ReadonlySet<number>): boolean {
  if (cursor.size === 0) return true;
  if (item.first === item.last) return !cursor.has(item.first);
  for (let i = item.first; i <= item.last; i++) if (cursor.has(i)) return false;
  return true;
}

import { SaxesParser } from "saxes";
import yauzl from "yauzl";
import { identityMap } from "./offset-map.ts";
import type { Extractor, Span } from "./types.ts";

/**
 * Word (.docx) and OpenDocument (.odt) text, read only (#231). A Writer's draft lives in a zip of XML, so a host reads
 * the file's bytes with `readSourceText` and gets the document as plain text: one paragraph per line. A "line" of a
 * `.docx` or `.odt` is therefore the paragraph's number, counted from 1 in document order with empty paragraphs
 * counted too (a table cell's paragraphs and a list item's count as paragraphs; a Word line wrap is not a line). That
 * is the place Search and Words show. Never written back.
 *
 * Read: `word/document.xml` (w:p paragraphs, w:t text, w:tab, w:br) and `content.xml` (text:p, text:h, text:span,
 * text:s, text:tab, text:line-break). Not read: footnotes, headers and footers, comments, deleted text of tracked
 * changes, text boxes' fallback copies. Language per span is not read yet (w:lang and fo:language are ignored, so the
 * project default applies).
 */

/** Limits on a zip taken from a user's folder: what it may hold and how large it may unpack to. */
export const OFFICE_LIMITS = {
  /** Entries in the zip's directory. A real document has tens. */
  maxEntries: 10_000,
  /** Bytes the one XML part may unpack to. */
  maxPartBytes: 64 * 1024 * 1024,
  /** Bytes all the parts read from one file may unpack to. */
  maxTotalBytes: 80 * 1024 * 1024,
} as const;

const TOO_LARGE = `a part of it unpacks past ${OFFICE_LIMITS.maxPartBytes / 1024 / 1024} MB or the parts past ${OFFICE_LIMITS.maxTotalBytes / 1024 / 1024} MB in all (a fixed limit, not a setting)`;

/** A file that is not read, with the reason in a Writer's words. */
export class OfficeRefused extends Error {}

const OFFICE_EXTENSIONS = [".docx", ".odt"] as const;

/** Whether the file's name says it is a zip of a document, not text: it is read with `readSourceText`. */
export const isOfficeFile = (path: string): boolean => {
  const p = path.toLowerCase();
  return OFFICE_EXTENSIONS.some((e) => p.endsWith(e));
};

/**
 * The text of a file's bytes: UTF-8 for a text file, the paragraphs for a `.docx` or `.odt`. Rejects with
 * `OfficeRefused` for a document it will not read (not a zip, password protected, too large, damaged).
 */
export async function readSourceText(path: string, bytes: Uint8Array): Promise<string> {
  if (!isOfficeFile(path)) return new TextDecoder("utf-8").decode(bytes);
  return officeParagraphs(path.toLowerCase().endsWith(".docx") ? "docx" : "odt", bytes).then((p) =>
    p.join("\n"),
  );
}

/** One span per non-empty line (a paragraph); the text is already decoded, so the map is the identity. */
export const officeTextExtractor: Extractor = {
  id: "office",
  kinds: ["docx", "odt"],
  extract(raw) {
    const spans: Span[] = [];
    let at = 0;
    for (const line of raw.split("\n")) {
      const lead = line.length - line.trimStart().length;
      const text = line.trim();
      if (text !== "") {
        const start = at + lead;
        spans.push({
          text,
          raw: [start, start + text.length],
          map: identityMap(start, text.length),
        });
      }
      at += line.length + 1;
    }
    return { spans, diagnostics: [] };
  },
};

type Kind = "docx" | "odt";

/** The paragraphs of a document's bytes, one string each, no newline inside. */
export async function officeParagraphs(kind: Kind, bytes: Uint8Array): Promise<string[]> {
  const part = kind === "docx" ? "word/document.xml" : "content.xml";
  const parts = await readParts(bytes, kind === "docx" ? [part] : [part, "META-INF/manifest.xml"]);
  if (kind === "odt" && parts.get("META-INF/manifest.xml")?.includes("encryption-data")) {
    throw new OfficeRefused("it is password protected: Vern cannot read it");
  }
  const xml = parts.get(part);
  if (xml === undefined) {
    throw new OfficeRefused(
      `it has no ${part}, so it is not a ${kind === "docx" ? "Word" : "OpenDocument text"} document`,
    );
  }
  return paragraphsOf(kind, xml);
}

/** Opens the zip from memory and reads the named parts, within the limits; nothing is written anywhere. */
function readParts(bytes: Uint8Array, names: string[]): Promise<Map<string, string>> {
  return new Promise((ok, fail) => {
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) {
        // A password-protected Word file is not a zip at all (it is an encrypted container).
        return fail(
          new OfficeRefused("it is not a zip of a document: password protected or damaged"),
        );
      }
      const found = new Map<string, string>();
      let total = 0;
      let done = false;
      const finish = (e?: Error) => {
        if (done) return;
        done = true;
        zip.close();
        if (e) fail(e);
        else ok(found);
      };
      if (zip.entryCount > OFFICE_LIMITS.maxEntries) {
        return finish(
          new OfficeRefused(
            `it has ${zip.entryCount} parts, over the limit of ${OFFICE_LIMITS.maxEntries}`,
          ),
        );
      }
      zip.on("error", () => finish(new OfficeRefused("it is damaged")));
      zip.on("end", () => finish());
      zip.on("entry", (entry: yauzl.Entry) => {
        // yauzl refuses `..`, absolute and backslash names; no entry is ever written to disk here.
        if (!names.includes(entry.fileName)) return zip.readEntry();
        if (entry.isEncrypted())
          return finish(new OfficeRefused("it is password protected: Vern cannot read it"));
        if (
          entry.uncompressedSize > OFFICE_LIMITS.maxPartBytes ||
          total + entry.uncompressedSize > OFFICE_LIMITS.maxTotalBytes
        ) {
          return finish(new OfficeRefused(TOO_LARGE));
        }
        zip.openReadStream(entry, (e, stream) => {
          if (e || !stream) return finish(new OfficeRefused("it is damaged"));
          const chunks: Buffer[] = [];
          let size = 0;
          stream.on("data", (c: Buffer) => {
            size += c.length;
            total += c.length;
            // The directory's size can lie: count what really comes out.
            if (size > OFFICE_LIMITS.maxPartBytes || total > OFFICE_LIMITS.maxTotalBytes) {
              stream.destroy();
              finish(new OfficeRefused(TOO_LARGE));
              return;
            }
            chunks.push(c);
          });
          stream.on("error", () => finish(new OfficeRefused("it is damaged")));
          stream.on("end", () => {
            found.set(entry.fileName, Buffer.concat(chunks).toString("utf8"));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

interface Names {
  paragraph: (n: string) => boolean;
  /** Elements whose whole subtree is not text of the document. */
  skip: (n: string) => boolean;
  text: (n: string) => boolean;
  tab: (n: string) => boolean;
  brk: (n: string) => boolean;
}

const DOCX: Names = {
  paragraph: (n) => n === "w:p",
  // mc:Fallback repeats a text box's Choice; deleted text, field codes and comment/footnote references are not prose.
  // Paragraph, run and section properties hold tab stops and the like, not text.
  skip: (n) =>
    n === "mc:Fallback" ||
    n === "w:del" ||
    n === "w:instrText" ||
    n === "w:delText" ||
    n === "w:pPr" ||
    n === "w:rPr" ||
    n === "w:sectPr",
  text: (n) => n === "w:t",
  tab: (n) => n === "w:tab",
  brk: (n) => n === "w:br" || n === "w:cr",
};

const ODT: Names = {
  paragraph: (n) => n === "text:p" || n === "text:h",
  skip: (n) =>
    n === "text:note" ||
    n === "text:tracked-changes" ||
    n === "office:annotation" ||
    n === "office:annotation-end",
  text: () => false,
  tab: (n) => n === "text:tab",
  brk: (n) => n === "text:line-break",
};

/** Walks the XML once; a paragraph is what lies between its open and close tags. Malformed XML keeps what was read. */
function paragraphsOf(kind: Kind, xml: string): string[] {
  const names = kind === "docx" ? DOCX : ODT;
  const out: string[] = [];
  const stack: string[] = [];
  let skip = 0;
  let inText = false;
  const parser = new SaxesParser({ xmlns: false, fileName: kind });
  parser.on("error", () => {
    // A damaged part: keep the paragraphs read so far; the parser stops.
  });
  parser.on("opentag", (tag) => {
    const n = tag.name;
    if (skip > 0 || names.skip(n)) {
      if (!tag.isSelfClosing) skip++;
      return;
    }
    if (names.paragraph(n)) stack.push("");
    else if (stack.length > 0) {
      if (names.tab(n)) stack[stack.length - 1] += "\t";
      else if (names.brk(n)) stack[stack.length - 1] += " ";
      else if (kind === "odt" && n === "text:s") {
        const c = Number(tag.attributes["text:c"] ?? 1);
        stack[stack.length - 1] += " ".repeat(
          Number.isFinite(c) ? Math.min(Math.max(c, 1), 1000) : 1,
        );
      } else if (kind === "docx" && n === "w:noBreakHyphen") stack[stack.length - 1] += "-";
    }
    if (names.text(n)) inText = true;
  });
  parser.on("text", (t) => {
    if (skip > 0 || stack.length === 0) return;
    if (kind === "docx" && !inText) return;
    stack[stack.length - 1] += t;
  });
  parser.on("closetag", (tag) => {
    const n = tag.name;
    if (skip > 0) {
      if (!tag.isSelfClosing) skip--;
      return;
    }
    if (names.skip(n)) return;
    if (names.text(n)) inText = false;
    if (names.paragraph(n)) {
      const p = stack.pop();
      // One paragraph is one line: any line end inside it is a space.
      if (p !== undefined) out.push(p.replace(/[\r\n\u2028\u2029]+/g, " "));
    }
  });
  try {
    parser.write(xml).close();
  } catch {
    // Same: what was read is what the user gets.
  }
  return out;
}

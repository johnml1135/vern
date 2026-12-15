import { crc32, deflateRawSync } from "node:zlib";

/** A zip with its entries stored, not compressed: enough to make small documents for tests and the fixture generator. */
export function zipStored(entries: { name: string; data: string | Uint8Array }[]): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const data = typeof e.data === "string" ? Buffer.from(e.data, "utf8") : Buffer.from(e.data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, data);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(data.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, name);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((a, b) => a + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, ...central, end]));
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * A minimal `.docx`: each paragraph is one `w:p` with its text split over two runs (as Word does after an edit), so a
 * word may straddle a run boundary. A paragraph may be a `{ runs }` list of its own.
 */
export function makeDocx(paragraphs: (string | { runs: string[] })[]): Uint8Array {
  const body = paragraphs
    .map((p) => {
      const runs = typeof p === "string" ? (p === "" ? [] : [p.slice(0, 1), p.slice(1)]) : p.runs;
      return `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr>${runs
        .map(
          (r) =>
            `<w:r><w:rPr><w:lang w:val="ta-IN"/></w:rPr><w:t xml:space="preserve">${esc(r)}</w:t></w:r>`,
        )
        .join("")}</w:p>`;
    })
    .join("");
  return zipStored([
    {
      name: "[Content_Types].xml",
      data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    },
    {
      name: "word/document.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr/></w:body></w:document>`,
    },
  ]);
}

/** A minimal `.odt`: a heading and paragraphs, each paragraph's text in a `text:span`. */
export function makeOdt(paragraphs: string[], heading?: string): Uint8Array {
  const h = heading ? `<text:h text:outline-level="1">${esc(heading)}</text:h>` : "";
  const body = paragraphs
    .map(
      (p) =>
        `<text:p text:style-name="P1"><text:span text:style-name="T1">${esc(p)}</text:span></text:p>`,
    )
    .join("");
  return zipStored([
    { name: "mimetype", data: "application/vnd.oasis.opendocument.text" },
    {
      name: "content.xml",
      data: `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text>${h}${body}</office:text></office:body></office:document-content>`,
    },
  ]);
}

/** A zip of one deflated part whose directory says it unpacks to `declared` bytes, however many it really does. */
export function zipDeflatedLying(name: string, data: Uint8Array, declared: number): Uint8Array {
  const n = Buffer.from(name, "utf8");
  const packed = deflateRawSync(data);
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8); // deflate
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(packed.length, 18);
  local.writeUInt32LE(declared, 22);
  local.writeUInt16LE(n.length, 26);
  const dir = Buffer.alloc(46);
  dir.writeUInt32LE(0x02014b50, 0);
  dir.writeUInt16LE(20, 4);
  dir.writeUInt16LE(20, 6);
  dir.writeUInt16LE(8, 10);
  dir.writeUInt32LE(crc, 16);
  dir.writeUInt32LE(packed.length, 20);
  dir.writeUInt32LE(declared, 24);
  dir.writeUInt16LE(n.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(dir.length + n.length, 12);
  end.writeUInt32LE(30 + n.length + packed.length, 16);
  return new Uint8Array(Buffer.concat([local, n, packed, dir, n, end]));
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

/**
 * A `.docx` that declares its languages the ways Word does: `w:docDefaults` (Latin en-US, complex script ta-IN),
 * a paragraph style `Quote` (based on `Base`, whose `w:val` is sw-KE), a character style `English` (en-GB) and direct
 * `w:lang` on a run. Paragraphs: 1 a Tamil run, 2 Tamil with an English run between, 3 a Swahili paragraph by its
 * style, 4 a run in the English character style, 5 one run holding both Tamil and English words.
 */
export function makeMixedDocx(): Uint8Array {
  const styles =
    `<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="en-US" w:eastAsia="ja-JP" w:bidi="ta-IN"/>` +
    "</w:rPr></w:rPrDefault></w:docDefaults>" +
    '<w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:lang w:val="sw-KE"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Quote"><w:basedOn w:val="Base"/></w:style>' +
    '<w:style w:type="character" w:styleId="English"><w:rPr><w:lang w:val="en-GB"/></w:rPr></w:style></w:styles>';
  const run = (t: string, rpr = "") =>
    `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ""}<w:t xml:space="preserve">${esc(t)}</w:t></w:r>`;
  const body =
    `<w:p>${run("நான் வந்தேன்", '<w:lang w:bidi="ta-IN"/>')}</w:p>` +
    `<w:p>${run("நான் ")}${run("went home", '<w:lang w:val="en-US"/>')}${run(" மீண்டும்")}</w:p>` +
    `<w:p><w:pPr><w:pStyle w:val="Quote"/></w:pPr>${run("Habari ya asubuhi")}</w:p>` +
    `<w:p>${run("the end", '<w:rStyle w:val="English"/>')}</w:p>` +
    `<w:p>${run("நான் home வந்தேன்")}</w:p>`;
  return zipStored([
    { name: "word/styles.xml", data: styles },
    {
      name: "word/document.xml",
      data: `<w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`,
    },
  ]);
}

/**
 * An `.odt` with its languages as LibreOffice writes them: a default paragraph style (Tamil, India), a named paragraph
 * style `Swahili` (sw, KE) with a child `SwahiliChild`, and an automatic text style `T1` (en, GB) on a span. Paragraphs:
 * 1 Tamil by the default, 2 Tamil with an English span, 3 Swahili by its style's parent, 4 an English span in
 * a Swahili paragraph.
 */
export function makeMixedOdt(): Uint8Array {
  const ns =
    'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" ' +
    'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const styles =
    `<office:document-styles ${ns}><office:styles>` +
    '<style:default-style style:family="paragraph"><style:text-properties fo:language="ta" fo:country="IN"/></style:default-style>' +
    '<style:style style:name="Swahili" style:family="paragraph"><style:text-properties fo:language="sw" fo:country="KE"/></style:style>' +
    "</office:styles></office:document-styles>";
  const content =
    `<office:document-content ${ns}><office:automatic-styles>` +
    '<style:style style:name="T1" style:family="text"><style:text-properties fo:language="en" fo:country="GB"/></style:style>' +
    '<style:style style:name="SwahiliChild" style:family="paragraph" style:parent-style-name="Swahili"/>' +
    "</office:automatic-styles><office:body><office:text>" +
    `<text:p>${esc("நான் வந்தேன்")}</text:p>` +
    `<text:p>${esc("நான் ")}<text:span text:style-name="T1">went home</text:span>${esc(" மீண்டும்")}</text:p>` +
    '<text:p text:style-name="SwahiliChild">Habari ya asubuhi</text:p>' +
    '<text:p text:style-name="Swahili">Hii ni <text:span text:style-name="T1">the end</text:span> kweli</text:p>' +
    "</office:text></office:body></office:document-content>";
  return zipStored([
    { name: "mimetype", data: "application/vnd.oasis.opendocument.text" },
    { name: "styles.xml", data: styles },
    { name: "content.xml", data: content },
  ]);
}

/** A run of a draft and the language Word or LibreOffice marks it with. */
export interface LangRunText {
  text: string;
  lang: string;
}

/**
 * A `.docx` whose runs declare their language as Word does for the language it proofs in (`w:val` for Latin text,
 * `w:bidi` for the complex scripts, Tamil among them), one paragraph per list of runs.
 */
export function makeLangDocx(paragraphs: LangRunText[][]): Uint8Array {
  const body = paragraphs
    .map(
      (runs) =>
        `<w:p>${runs
          .map(
            (r) =>
              `<w:r><w:rPr><w:lang w:val="${r.lang}" w:bidi="${r.lang}"/></w:rPr><w:t xml:space="preserve">${esc(r.text)}</w:t></w:r>`,
          )
          .join("")}</w:p>`,
    )
    .join("");
  return zipStored([
    {
      name: "word/document.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`,
    },
  ]);
}

/** An `.odt` whose spans carry an automatic text style per language (`fo:language` and `fo:country`), as LibreOffice writes it. */
export function makeLangOdt(paragraphs: LangRunText[][]): Uint8Array {
  const ns =
    'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" ' +
    'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const langs = [...new Set(paragraphs.flat().map((r) => r.lang))];
  const styles = langs
    .map((l) => {
      const [language, country] = l.split("-");
      return `<style:style style:name="L${l.replace("-", "_")}" style:family="text"><style:text-properties fo:language="${language}" fo:country="${country ?? "none"}"/></style:style>`;
    })
    .join("");
  const body = paragraphs
    .map(
      (runs) =>
        `<text:p>${runs
          .map(
            (r) =>
              `<text:span text:style-name="L${r.lang.replace("-", "_")}">${esc(r.text)}</text:span>`,
          )
          .join("")}</text:p>`,
    )
    .join("");
  return zipStored([
    { name: "mimetype", data: "application/vnd.oasis.opendocument.text" },
    {
      name: "content.xml",
      data: `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${ns}><office:automatic-styles>${styles}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`,
    },
  ]);
}

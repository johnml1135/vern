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

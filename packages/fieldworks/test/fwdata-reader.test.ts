import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { RawObject } from "../src/fwdata-reader.ts";
import { readFwdata } from "../src/fwdata-reader.ts";

const CLASSES = new Set(["LexEntry", "LangProject"]);

function write(content: string | Buffer): string {
  const p = join(mkdtempSync(join(tmpdir(), "vern-rd-")), "x.fwdata");
  writeFileSync(p, content);
  return p;
}

async function read(path: string, hwm?: number): Promise<RawObject[]> {
  const out: RawObject[] = [];
  await readFwdata(path, CLASSES, (o) => out.push(o), hwm);
  return out;
}

const doc = (body: string) =>
  `<?xml version="1.0" encoding="utf-8"?>\n<languageproject version="7000072">\n${body}\n</languageproject>\n`;

const ENTRY = `<rt class="LexEntry" guid="g1"><CitationForm><AUni ws="xx">kitab&amp;ك&#x1F600;تاب</AUni></CitationForm></rt>`;

describe("readFwdata streaming edges", () => {
  test("every chunk size from 1 byte gives the same objects (splits tags and multibyte chars)", async () => {
    const p = write(doc(ENTRY));
    const whole = await read(p);
    expect(whole[0]?.fields.get("CitationForm")?.multi).toEqual({ xx: "kitab&ك😀تاب" });
    for (const hwm of [1, 2, 3, 5, 7, 16]) {
      expect(await read(p, hwm)).toEqual(whole);
    }
  });

  test("raw multibyte characters split across chunks are not corrupted", async () => {
    const p = write(
      doc(
        `<rt class="LexEntry" guid="g1"><CitationForm><AUni ws="xx">كتاب😀é</AUni></CitationForm></rt>`,
      ),
    );
    for (const hwm of [1, 2, 3]) {
      const [o] = await read(p, hwm);
      expect(o?.fields.get("CitationForm")?.multi.xx).toBe("كتاب😀é");
    }
  });

  test("CDATA text is collected", async () => {
    const p = write(
      doc(
        `<rt class="LexEntry" guid="g1"><CitationForm><AUni ws="xx"><![CDATA[a<b&c]]></AUni></CitationForm></rt>`,
      ),
    );
    expect((await read(p, 4))[0]?.fields.get("CitationForm")?.multi.xx).toBe("a<b&c");
  });

  test("a UTF-8 BOM is accepted", async () => {
    const p = write(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(doc(ENTRY))]));
    expect(await read(p)).toHaveLength(1);
    expect(await read(p, 1)).toHaveLength(1);
  });

  test("a truncated file rejects with an error", async () => {
    const text = doc(ENTRY + ENTRY.replace("g1", "g2"));
    const p = write(text.slice(0, text.length - 60));
    await expect(read(p)).rejects.toThrow();
    await expect(read(p, 3)).rejects.toThrow();
  });

  test("a file that is not XML rejects", async () => {
    await expect(read(write("this is not xml"))).rejects.toThrow();
    await expect(read(write('{"json": true}\n'))).rejects.toThrow();
  });

  test("an empty file rejects", async () => {
    await expect(read(write(""))).rejects.toThrow();
  });

  test("a missing file rejects", async () => {
    await expect(read(join(tmpdir(), "vern-does-not-exist.fwdata"))).rejects.toThrow();
  });

  test("a Run without ws outside an AStr gets an empty ws and its text", async () => {
    const p = write(
      doc(`<rt class="LexEntry" guid="g1"><Note><Str><Run>plain</Run></Str></Note></rt>`),
    );
    expect((await read(p))[0]?.fields.get("Note")?.runs).toEqual([{ ws: "", text: "plain" }]);
  });

  test("ws list is one space-separated Uni (real FieldWorks) or one Uni each", async () => {
    const p = write(
      doc(
        `<rt class="LangProject" guid="lp"><VernWss><Uni>seh seh-fonipa-x-etic</Uni></VernWss><AnalysisWss><Uni>en</Uni><Uni>pt</Uni></AnalysisWss></rt>`,
      ),
    );
    const [o] = await read(p);
    expect(o?.fields.get("VernWss")?.unis).toEqual(["seh seh-fonipa-x-etic"]);
    expect(o?.fields.get("AnalysisWss")?.unis).toEqual(["en", "pt"]);
  });
});

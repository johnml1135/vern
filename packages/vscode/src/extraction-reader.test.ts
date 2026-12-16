import { describe, expect, it } from "vitest";
import { extractionReader } from "./extraction-reader.ts";
import { type Doc, type DocumentView, OpenDocuments } from "./open-documents.ts";

class FakeDoc implements DocumentView {
  version = 1;
  languageId = "plaintext";
  readonly uri = { toString: () => "file:///a.txt" };
  text: string;
  constructor(text: string) {
    this.text = text;
  }
  get lineCount() {
    return this.text.split("\n").length;
  }
  getText() {
    return this.text;
  }
}

function setup() {
  const sources: string[] = [];
  const failures: string[] = [];
  const docs = new OpenDocuments<FakeDoc>({ log: () => {} });
  const extraction = docs.reader(
    extractionReader<FakeDoc>({
      source: (view, text) => {
        sources.push(text);
        return { path: "/a.txt", text, languageId: view.languageId };
      },
      failed: (key, message) => failures.push(`${key}: ${message}`),
    }),
  );
  return { docs, extraction, sources, failures };
}

describe("the shared extraction reader (#468)", () => {
  it("extracts a document once per version for every caller", async () => {
    const { docs, extraction, sources } = setup();
    const doc = new FakeDoc("Hello world.");
    docs.open(doc);
    const rec = docs.get("file:///a.txt") as Doc<FakeDoc>;
    const [x, y] = await Promise.all([extraction.read(rec), extraction.read(rec)]);
    expect(x).toBe(y);
    expect(x?.value.file).toEqual({
      path: "/a.txt",
      text: "Hello world.",
      languageId: "plaintext",
    });
    expect(x?.value.extraction?.spans.length).toBeGreaterThan(0);
    expect(await extraction.read(rec)).toBe(x);
    expect(sources).toEqual(["Hello world."]);
  });

  it("a caller that asks while the extraction is running shares it: one extraction, not one per caller", async () => {
    const { docs, extraction, sources } = setup();
    docs.open(new FakeDoc("Hello world."));
    const rec = docs.get("file:///a.txt") as Doc<FakeDoc>;
    const first = extraction.read(rec);
    // The extraction has started and has not finished: its source file was made, and no answer exists yet.
    expect(sources).toHaveLength(1);
    expect(extraction.latest(rec)).toBeUndefined();
    const late = extraction.read(rec);
    expect(sources).toHaveLength(1);
    expect(await late).toBe(await first);
    expect(sources).toHaveLength(1);
  });

  it("the next version is extracted again, from its own text", async () => {
    const { docs, extraction, sources } = setup();
    const doc = new FakeDoc("one");
    docs.open(doc);
    const rec = docs.get("file:///a.txt") as Doc<FakeDoc>;
    await extraction.read(rec);
    doc.text = "two words";
    doc.version = 2;
    docs.change(doc);
    const again = await extraction.read(rec);
    expect(again?.version).toBe(2);
    expect(again?.value.file.text).toBe("two words");
    expect(sources).toEqual(["one", "two words"]);
  });

  it("an edit during the read answers undefined and reports no failure", async () => {
    const { docs, extraction, failures } = setup();
    const doc = new FakeDoc("one");
    docs.open(doc);
    const rec = docs.get("file:///a.txt") as Doc<FakeDoc>;
    const pending = extraction.read(rec);
    doc.version = 2;
    docs.change(doc);
    expect(await pending).toBeUndefined();
    expect(failures).toEqual([]);
  });
});

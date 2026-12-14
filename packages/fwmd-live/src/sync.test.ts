import { describe, expect, it } from "vitest";
import { createFwmdEditor } from "./editor.ts";
import { SimHost } from "./sim-host.ts";

const SAMPLE = [
  "---",
  "fwmd: 1",
  "---",
  "",
  "## Heading",
  "",
  "The prefix [mang-]{.v} here.",
  "",
  "second paragraph",
  "third paragraph",
  "",
].join("\n");

/** A webview wired to a simulated host; `settle` waits for every message in flight. */
function open(text: string, applyDelayMs = 0) {
  const host = new SimHost(text, { applyDelayMs });
  const parent = document.createElement("div");
  document.body.append(parent);
  const editor = createFwmdEditor(parent, (m) => void host.receive(m));
  host.toWeb = (m) => queueMicrotask(() => editor.receive(m));
  const settle = async () => {
    for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, applyDelayMs + 2));
  };
  return { host, editor, settle, parent };
}

describe("document sync between the webview and the host", () => {
  it("opens with the document's text", async () => {
    const { host, editor, settle } = open(SAMPLE);
    await settle();
    expect(editor.view?.state.doc.toString()).toBe(host.text);
    editor.destroy();
  });

  it("carries a typed change to the document", async () => {
    const { host, editor, settle } = open(SAMPLE);
    await settle();
    editor.view?.dispatch({ changes: { from: 0, insert: "X" }, selection: { anchor: 1 } });
    await settle();
    expect(host.text).toBe(`X${SAMPLE}`);
    expect(host.resyncs).toBe(0);
    editor.destroy();
  });

  it("carries an outside change into the webview", async () => {
    const { host, editor, settle } = open(SAMPLE);
    await settle();
    host.externalEdit([
      { start: { line: 8, character: 0 }, end: { line: 8, character: 6 }, text: "SECOND" },
    ]);
    await settle();
    expect(editor.view?.state.doc.toString()).toBe(host.text);
    expect(host.text).toContain("SECOND paragraph");
    expect(host.resyncs).toBe(0);
    editor.destroy();
  });

  it("merges a typed change and an outside change made at once", async () => {
    const { host, editor, settle } = open(SAMPLE);
    await settle();
    // Typed in the webview (not yet confirmed) while the text editor edits another line.
    editor.view?.dispatch({ changes: { from: 0, insert: "A" } });
    host.externalEdit([
      { start: { line: 9, character: 0 }, end: { line: 9, character: 0 }, text: "B" },
    ]);
    await settle();
    expect(host.text).toBe(editor.view?.state.doc.toString());
    expect(host.text.startsWith("A---")).toBe(true);
    expect(host.text).toContain("Bthird paragraph");
    expect(host.resyncs).toBe(0);
    editor.destroy();
  });

  it("treats a CRLF document as the same text", async () => {
    const crlf = SAMPLE.replace(/\n/g, "\r\n");
    const { editor, settle } = open(crlf);
    await settle();
    expect(editor.view?.state.doc.toString()).toBe(SAMPLE);
    editor.destroy();
  });

  it("keeps every typed character while outside edits land during a slow applyEdit", async () => {
    const { host, editor, settle } = open(SAMPLE, 30);
    await settle();
    const view = editor.view;
    if (!view) throw new Error("no view");
    const typing = (async () => {
      for (const ch of "0123456789abcdefghij") {
        view.dispatch({ changes: { from: view.state.doc.length - 1, insert: ch } });
        await new Promise((r) => setTimeout(r, 15));
      }
    })();
    const outside = (async () => {
      for (let i = 0; i < 5; i++) {
        await new Promise((r) => setTimeout(r, 60));
        host.externalEdit([
          { start: { line: 2, character: 0 }, end: { line: 2, character: 0 }, text: `#${i}` },
        ]);
      }
    })();
    await Promise.all([typing, outside]);
    await settle();
    expect(editor.view?.state.doc.toString()).toBe(host.text);
    expect(host.text).toContain("0123456789abcdefghij");
    expect(host.resyncs).toBe(0);
    editor.destroy();
  });

  it("converges after an outside edit that moves the lines an edit in flight was aimed at", async () => {
    const { host, editor, settle } = open(SAMPLE, 30);
    await settle();
    editor.view?.dispatch({ changes: { from: editor.view.state.doc.length - 1, insert: "Z" } });
    await new Promise((r) => setTimeout(r, 5));
    // A new first line while "Z" is being applied at its old line number.
    host.externalEdit([
      { start: { line: 0, character: 0 }, end: { line: 0, character: 0 }, text: "new line\n" },
    ]);
    await settle();
    expect(editor.view?.state.doc.toString()).toBe(host.text);
    expect(host.resyncs).toBeLessThanOrEqual(1);
    editor.destroy();
  });

  it("always converges: random typing and outside edits, with a slow applyEdit", async () => {
    let seed = 12345;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    let resyncs = 0;
    for (let round = 0; round < 12; round++) {
      const { host, editor, settle } = open(SAMPLE, round % 3 === 0 ? 0 : round % 3 === 1 ? 3 : 6);
      await settle();
      for (let step = 0; step < 30; step++) {
        const view = editor.view;
        if (!view) throw new Error("no view");
        if (rnd(2) === 0) {
          const at = rnd(view.state.doc.length + 1);
          view.dispatch({ changes: { from: at, insert: String.fromCharCode(97 + rnd(26)) } });
        } else {
          const lines = host.text.split("\n");
          const line = rnd(lines.length);
          const ch = rnd((lines[line]?.length ?? 0) + 1);
          host.externalEdit([
            { start: { line, character: ch }, end: { line, character: ch }, text: "#" },
          ]);
        }
        await new Promise((r) => setTimeout(r, rnd(7)));
      }
      await settle();
      expect(editor.view?.state.doc.toString()).toBe(host.text);
      resyncs += host.resyncs;
      editor.destroy();
    }
    // Recorded, not required to be zero: an outside edit that lands while an edit is in flight is a real race.
    console.log(`random interleavings: 12 rounds x 30 steps, ${resyncs} resync(s)`);
  }, 60_000);
});

describe("a document the host will not change", () => {
  it("blocks typing and says so once, instead of resetting the page on every key", async () => {
    const host = new SimHost(SAMPLE, { readOnly: true });
    const parent = document.createElement("div");
    document.body.append(parent);
    const editor = createFwmdEditor(parent, (m) => void host.receive(m));
    host.toWeb = (m) => queueMicrotask(() => editor.receive(m));
    const settle = async () => {
      for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 3));
    };
    await settle();
    // The first key is refused by the host: one reset, and from then on the page is read only with a notice.
    editor.view?.dispatch({ changes: { from: 0, insert: "X" }, selection: { anchor: 1 } });
    await settle();
    expect(host.refused).toBe(1);
    expect(host.resyncs).toBe(1);
    expect(editor.view?.state.doc.toString()).toBe(SAMPLE);
    expect(parent.querySelector<HTMLElement>(".cm-fw-readonly")?.hidden).toBe(false);
    expect(editor.view?.state.readOnly).toBe(true);
    // Keys after that do not reach the host at all.
    editor.view?.contentDOM.dispatchEvent(
      new InputEvent("beforeinput", { data: "Y", inputType: "insertText", cancelable: true }),
    );
    await settle();
    expect(host.refused).toBe(1);
    expect(host.resyncs).toBe(1);
    editor.destroy();
  });

  it("types again once the document changes from elsewhere (a refusal that was only for a moment)", async () => {
    const host = new SimHost(SAMPLE, { readOnly: true });
    const parent = document.createElement("div");
    document.body.append(parent);
    const editor = createFwmdEditor(parent, (m) => void host.receive(m));
    host.toWeb = (m) => queueMicrotask(() => editor.receive(m));
    const settle = async () => {
      for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 3));
    };
    await settle();
    editor.view?.dispatch({ changes: { from: 0, insert: "X" }, selection: { anchor: 1 } });
    await settle();
    expect(editor.view?.state.readOnly).toBe(true);
    // The file is writable again, and another editor changes it: the page must not stay read only for the tab's life.
    host.readOnly = false;
    host.externalEdit([
      { start: { line: 0, character: 0 }, end: { line: 0, character: 0 }, text: "Z" },
    ]);
    await settle();
    expect(editor.view?.state.readOnly).toBe(false);
    expect(parent.querySelector<HTMLElement>(".cm-fw-readonly")?.hidden).toBe(true);
    editor.view?.dispatch({ changes: { from: 0, insert: "Y" }, selection: { anchor: 1 } });
    await settle();
    expect(host.text.startsWith("YZ")).toBe(true);
    editor.destroy();
  });

  it("types again when an outside change lands while the refused push is in flight", async () => {
    const host = new SimHost(SAMPLE, { readOnly: true, applyDelayMs: 40 });
    const parent = document.createElement("div");
    document.body.append(parent);
    const editor = createFwmdEditor(parent, (m) => void host.receive(m));
    host.toWeb = (m) => queueMicrotask(() => editor.receive(m));
    const settle = async () => {
      for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 6));
    };
    await settle();
    editor.view?.dispatch({ changes: { from: 0, insert: "X" }, selection: { anchor: 1 } });
    // The push is in flight (applyEdits takes 40 ms) and will be refused; another editor changes the file first, so
    // the refusal belongs to a document that has just been changed from elsewhere.
    await new Promise((r) => setTimeout(r, 10));
    host.externalEdit([
      { start: { line: 8, character: 0 }, end: { line: 8, character: 0 }, text: "Z" },
    ]);
    await settle();
    host.readOnly = false;
    expect(host.refused).toBe(0);
    expect(editor.view?.state.readOnly).toBe(false);
    expect(parent.querySelector<HTMLElement>(".cm-fw-readonly")?.hidden).toBe(true);
    editor.destroy();
  });

  it("shows no notice on a writable document", async () => {
    const host = new SimHost(SAMPLE);
    const parent = document.createElement("div");
    document.body.append(parent);
    const editor = createFwmdEditor(parent, (m) => void host.receive(m));
    host.toWeb = (m) => queueMicrotask(() => editor.receive(m));
    await new Promise((r) => setTimeout(r, 30));
    expect(parent.querySelector<HTMLElement>(".cm-fw-readonly")?.hidden).toBe(true);
    editor.destroy();
  });
});

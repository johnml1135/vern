import { describe, expect, it } from "vitest";
import { DocAuthority, MAX_LOG } from "./authority.ts";
import { createFwmdEditor } from "./editor.ts";
import { glossLabels } from "./labels.ts";
import { SimDocument, SimHost } from "./sim-host.ts";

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
function open(text: string | SimDocument, applyDelayMs = 0, pushDelayMs = 0) {
  const host = new SimHost(text, { applyDelayMs });
  const parent = document.createElement("div");
  document.body.append(parent);
  const editor = createFwmdEditor(parent, (m) => void host.receive(m), { pushDelayMs });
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

  it("keeps a keystroke when an outside edit moves its line while it is on its way", async () => {
    const { host, editor, settle } = open(SAMPLE, 30);
    await settle();
    const view = editor.view;
    if (!view) throw new Error("no view");
    view.dispatch({ changes: { from: view.state.doc.length - 1, insert: "Z" } });
    await new Promise((r) => setTimeout(r, 5));
    // A new first line while "Z" is being applied at its old line number.
    host.externalEdit([
      { start: { line: 0, character: 0 }, end: { line: 0, character: 0 }, text: "new line\n" },
    ]);
    await settle();
    expect(view.state.doc.toString()).toBe(host.text);
    expect(host.text.startsWith("new line\n---")).toBe(true);
    expect(host.text).toContain("third paragraphZ");
    expect(host.resyncs).toBe(0);
    expect(host.refused).toBe(0);
    expect(view.state.readOnly).toBe(false);
    editor.destroy();
  });

  it("keeps every keystroke while outside edits keep moving the lines", async () => {
    const { host, editor, settle } = open(SAMPLE, 12);
    await settle();
    const view = editor.view;
    if (!view) throw new Error("no view");
    const typing = (async () => {
      for (let i = 0; i < 25; i++) {
        view.dispatch({ changes: { from: view.state.doc.length - 1, insert: `<${i}>` } });
        await new Promise((r) => setTimeout(r, 7));
      }
    })();
    const outside = (async () => {
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setTimeout(r, 17));
        host.externalEdit([
          { start: { line: 0, character: 0 }, end: { line: 0, character: 0 }, text: `l${i}\n` },
        ]);
      }
    })();
    await Promise.all([typing, outside]);
    await settle();
    expect(view.state.doc.toString()).toBe(host.text);
    for (let i = 0; i < 25; i++) expect(host.text).toContain(`<${i}>`);
    expect(host.resyncs).toBe(0);
    expect(host.refused).toBe(0);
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
      const typed: string[] = [];
      let inserted = 0;
      for (let step = 0; step < 30; step++) {
        const view = editor.view;
        if (!view) throw new Error("no view");
        if (rnd(2) === 0) {
          const at = rnd(view.state.doc.length + 1);
          const token = `<${typed.length}>`;
          typed.push(token);
          inserted += token.length;
          view.dispatch({ changes: { from: at, insert: token } });
        } else if (rnd(3) === 0) {
          // An outside edit that moves lines.
          host.externalEdit([
            { start: { line: 0, character: 0 }, end: { line: 0, character: 0 }, text: "moved\n" },
          ]);
          inserted += 6;
        } else {
          const lines = host.text.split("\n");
          const line = rnd(lines.length);
          const ch = rnd((lines[line]?.length ?? 0) + 1);
          host.externalEdit([
            { start: { line, character: ch }, end: { line, character: ch }, text: "#" },
          ]);
          inserted += 1;
        }
        await new Promise((r) => setTimeout(r, rnd(7)));
      }
      await settle();
      expect(editor.view?.state.doc.toString()).toBe(host.text);
      // Nothing typed or edited from outside was lost: every inserted character is in the text.
      expect(host.text.length).toBe(SAMPLE.length + inserted);
      expect(host.refused).toBe(0);
      resyncs += host.resyncs;
      editor.destroy();
    }
    expect(resyncs).toBe(0);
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
    // The file is writable again by then: the push is made again over the changed text and is accepted.
    host.readOnly = false;
    await settle();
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

describe("typing is pushed once it pauses (one undo step per burst, #272)", () => {
  it("makes one document change of a burst of keystrokes", async () => {
    const { host, editor, settle } = open(SAMPLE, 0, 40);
    await settle();
    const view = editor.view;
    if (!view) throw new Error("no view");
    for (const ch of "hello") view.dispatch({ changes: { from: 0, insert: ch } });
    expect(host.edits).toBe(0);
    await settle();
    expect(host.edits).toBe(1);
    expect(host.text.startsWith("olleh---")).toBe(true);
    expect(host.resyncs).toBe(0);
    editor.destroy();
  });

  it("a flush before a save brings the last characters into the document", async () => {
    const { host, editor, settle } = open(SAMPLE, 0, 60_000);
    await settle();
    const view = editor.view;
    if (!view) throw new Error("no view");
    view.dispatch({ changes: { from: 0, insert: "last" } });
    await settle();
    expect(host.text).toBe(SAMPLE);
    await host.session.flush();
    expect(host.text).toBe(`last${SAMPLE}`);
    expect(host.edits).toBe(1);
    editor.destroy();
  });

  it("a flush with nothing typed answers at once", async () => {
    const { host, editor, settle } = open(SAMPLE, 0, 60_000);
    await settle();
    await host.session.flush();
    expect(host.edits).toBe(0);
    editor.destroy();
  });

  it("an outside edit does not restart the wait, and typing waiting for it is merged over the outside edit", async () => {
    const { host, editor, settle } = open(SAMPLE, 0, 40);
    await settle();
    const view = editor.view;
    if (!view) throw new Error("no view");
    view.dispatch({ changes: { from: 0, insert: "T" } });
    host.externalEdit([
      { start: { line: 0, character: 0 }, end: { line: 0, character: 0 }, text: "top\n" },
    ]);
    await settle();
    expect(host.text.startsWith("top\nT---")).toBe(true);
    expect(view.state.doc.toString()).toBe(host.text);
    expect(host.resyncs).toBe(0);
    editor.destroy();
  });
});

describe("a reset keeps what was typed and not yet sent", () => {
  it("moves the typing onto the host's new text", async () => {
    const { host, editor, settle } = open(SAMPLE, 0, 40);
    await settle();
    const view = editor.view;
    if (!view) throw new Error("no view");
    view.dispatch({ changes: { from: view.state.doc.length - 1, insert: "Q" } });
    // The document changes under the page and the two sides are reset before the typing was sent.
    host.externalEdit([
      { start: { line: 0, character: 0 }, end: { line: 0, character: 0 }, text: "above\n" },
    ]);
    host.session.resync();
    await settle();
    expect(host.text.startsWith("above\n---")).toBe(true);
    expect(host.text).toContain("third paragraphQ");
    expect(editor.view?.state.doc.toString()).toBe(host.text);
    editor.destroy();
  });
});

describe("a reset caused by a push keeps the typing the host did not take", () => {
  it("merges the typed text when the push found the document changed behind the host's back", async () => {
    const { host, editor, settle } = open(SAMPLE, 20, 0);
    await settle();
    const view = editor.view;
    if (!view) throw new Error("no view");
    // The document changes with no event reaching the host: the next push finds the two texts differ and resets.
    host.document.text = `silent\n${SAMPLE}`;
    host.document.version++; // VS Code counts every change
    view.dispatch({ changes: { from: view.state.doc.length - 1, insert: "K" } });
    await settle();
    expect(host.resyncs).toBe(1);
    expect(host.text.startsWith("silent\n---")).toBe(true);
    expect(host.text).toContain("third paragraphK");
    expect(view.state.doc.toString()).toBe(host.text);
    editor.destroy();
  });
});

describe("a reset moves typing between distant outside edits to the right place", () => {
  it("keeps typing in the middle of the text where it was typed", async () => {
    const { host, editor, settle } = open(SAMPLE, 0, 60_000);
    await settle();
    const view = editor.view;
    if (!view) throw new Error("no view");
    const at = view.state.doc.toString().indexOf("second paragraph") + 6;
    view.dispatch({ changes: { from: at, insert: "MID" } });
    // Two distant changes the host never reported, then a reset.
    host.document.text = `top\n${SAMPLE}END`;
    host.document.version++; // VS Code counts every change
    host.session.resync();
    await settle();
    await host.session.flush();
    expect(host.text).toBe(`top\n${SAMPLE.replace("second paragraph", "secondMID paragraph")}END`);
    editor.destroy();
  });
});

describe("typing on a line an outside edit changed (#355)", () => {
  it("the host's line wins and the typed text is kept once, at the line edge", async () => {
    const { host, editor, settle } = open(SAMPLE, 0, 60_000);
    await settle();
    const view = editor.view;
    if (!view) throw new Error("no view");
    const at = view.state.doc.toString().indexOf("second paragraph") + 6;
    view.dispatch({ changes: { from: at, insert: "MID" } });
    // The same line is replaced from outside, and the two sides are reset before the typing was sent.
    host.document.text = SAMPLE.replace("second paragraph", "HOST line");
    host.document.version++; // VS Code counts every change
    host.session.resync();
    await settle();
    await host.session.flush();
    const lines = host.text.split("\n");
    const i = lines.findIndex((l) => l.includes("HOST line"));
    expect(i).toBeGreaterThan(-1);
    // The host's line is whole and present once; the typing is present once, on that line's edge.
    expect(host.text.split("HOST line").length - 1).toBe(1);
    expect(host.text.split("MID").length - 1).toBe(1);
    expect(host.text).not.toContain("second");
    // The host's line stays whole; the typing sits at its edge (the start of the next line), never inside it.
    expect(lines[i]).toBe("HOST line");
    expect(lines[i + 1]).toBe("MIDthird paragraph");
    expect(view.state.doc.toString()).toBe(host.text);
    editor.destroy();
  });
});

describe("a resync a push did not cause keeps the typing (#355)", () => {
  it("does not tell the page to drop its typing after an earlier push was taken", async () => {
    const { host, editor, settle } = open(SAMPLE, 0, 0);
    await settle();
    const view = editor.view;
    if (!view) throw new Error("no view");
    view.dispatch({ changes: { from: 0, insert: "A" } });
    await settle();
    expect(host.text.startsWith("A---")).toBe(true);
    // Later the document changes without an event the host can follow, and an event finds the two texts differ.
    host.document.text = `silent\n${host.text}`;
    host.document.version++; // VS Code counts every change
    host.session.onDocumentChange([
      { start: { line: 0, character: 0 }, end: { line: 0, character: 0 }, text: "" },
    ]);
    await settle();
    const inits = host.posted.filter((m) => m.type === "init");
    const last = inits[inits.length - 1];
    expect(last?.type === "init" && last.drop).toBe(false);
    editor.destroy();
  });
});

describe("two live editors on one document", () => {
  it("each sees the other's typing, and neither loses a keystroke", async () => {
    const doc = new SimDocument(SAMPLE);
    const a = open(doc, 3, 0);
    const b = open(doc, 3, 0);
    await a.settle();
    await b.settle();
    const va = a.editor.view;
    const vb = b.editor.view;
    if (!va || !vb) throw new Error("no view");
    for (let i = 0; i < 8; i++) {
      va.dispatch({ changes: { from: 0, insert: `a${i}` } });
      vb.dispatch({ changes: { from: vb.state.doc.length - 1, insert: `b${i}` } });
      await new Promise((r) => setTimeout(r, 4));
    }
    await a.settle();
    await b.settle();
    expect(va.state.doc.toString()).toBe(doc.text);
    expect(vb.state.doc.toString()).toBe(doc.text);
    for (let i = 0; i < 8; i++) {
      expect(doc.text).toContain(`a${i}`);
      expect(doc.text).toContain(`b${i}`);
    }
    expect(a.host.resyncs + b.host.resyncs).toBe(0);
    a.editor.destroy();
    b.editor.destroy();
  });
});

describe("the authority's log", () => {
  it("is trimmed, and a client further behind than the log reaches gets a fresh start", () => {
    const a = new DocAuthority("x", 1);
    for (let i = 0; i < MAX_LOG * 3; i++)
      a.applyExternal([
        { start: { line: 0, character: 0 }, end: { line: 0, character: 0 }, text: "y" },
      ]);
    expect(a.version).toBe(MAX_LOG * 3);
    expect(a.updatesSince(0)).toBeUndefined();
    expect(a.updatesSince(a.version - 5)?.length).toBe(5);
    expect(a.text.length).toBe(1 + MAX_LOG * 3);
  });
});

describe("a reveal from the host (a Problems click, #273)", () => {
  it("puts the caret at the position and keeps the text", async () => {
    const { host, editor, settle } = open(SAMPLE);
    await settle();
    // happy-dom fires selectionchange inside focus(), where a browser does it later; focus is not what this checks.
    if (editor.view) editor.view.focus = () => undefined;
    expect(host.session.reveal({ line: 8, character: 7 })).toBe(true);
    await settle();
    const state = editor.view?.state;
    const at = state?.doc.line(9).from ?? 0;
    expect(state?.selection.main.head).toBe(at + 7);
    expect(state?.doc.toString()).toBe(host.text);
    // A position past the end lands on the last line, not an error.
    host.session.reveal({ line: 500, character: 500 });
    await settle();
    expect(editor.view?.state.selection.main.head).toBe(editor.view?.state.doc.length);
    editor.destroy();
  });

  it("is refused before the page is up", () => {
    const host = new SimHost(SAMPLE);
    expect(host.session.reveal({ line: 1, character: 0 })).toBe(false);
  });
});

describe("the cap on findings", () => {
  const item = (i: number, source: string) => ({
    start: { line: 0, character: 0 },
    end: { line: 0, character: 1 },
    severity: 1 as const,
    message: `m${i}`,
    source,
  });
  it("says how many of how many findings are shown, by source, and says nothing when all are", async () => {
    const { editor, settle, parent } = open(SAMPLE);
    await settle();
    const note = () => parent.querySelector<HTMLElement>(".cm-fw-findings-note");
    expect(note()?.hidden).toBe(true);
    editor.receive({
      type: "diagnostics",
      items: [item(1, "fwmd"), item(2, "fwmd"), item(3, "vern")],
      guideTotal: 12345,
      otherTotal: 1,
    });
    expect(note()?.hidden).toBe(false);
    expect(note()?.textContent).toBe(
      "2 of 12,345 Guide findings shown (errors first), plus 1 other",
    );
    editor.receive({ type: "diagnostics", items: [item(1, "fwmd")], guideTotal: 1, otherTotal: 0 });
    expect(note()?.hidden).toBe(true);
    editor.destroy();
  });
});

describe("the first read of a large Guide (#381)", () => {
  it("says the Guide is being checked until the host says it is not", async () => {
    const { editor, settle, parent } = open(SAMPLE);
    await settle();
    const note = () => parent.querySelector<HTMLElement>(".cm-fw-findings-note");
    editor.receive({ type: "diagnostics", items: [], checking: true });
    expect(note()?.hidden).toBe(false);
    expect(note()?.textContent).toBe("Checking this large Guide...");
    editor.receive({ type: "diagnostics", items: [] });
    expect(note()?.hidden).toBe(true);
    editor.destroy();
  });

  it("the session sends the flag with the diagnostics while the host is reading, and drops it after", async () => {
    const { host, editor, settle, parent } = open(SAMPLE);
    host.checking = true;
    host.session.sendDiagnostics();
    await settle();
    const note = () => parent.querySelector<HTMLElement>(".cm-fw-findings-note");
    expect(note()?.textContent).toBe("Checking this large Guide...");
    host.checking = false;
    host.session.sendDiagnostics();
    await settle();
    expect(note()?.hidden).toBe(true);
    editor.destroy();
  });
});

describe("the cost of a key", () => {
  it("never copies the document's whole text for a push or its echo (#264)", async () => {
    const { host, editor, settle } = open(SAMPLE);
    await settle();
    const before = host.textReads;
    for (let i = 0; i < 5; i++) {
      editor.view?.dispatch({ changes: { from: 0, insert: "k" }, selection: { anchor: 1 } });
      await settle();
    }
    expect(host.text.startsWith("kkkkk")).toBe(true);
    expect(host.textReads).toBe(before);
    expect(host.resyncs).toBe(0);
    editor.destroy();
  });
});

describe("a document the authority does not mirror", () => {
  /** An event the host cannot follow: the document gained text, and the event says nothing of it. */
  async function drift(text: string) {
    const { host, editor, settle } = open(SAMPLE);
    await settle();
    host.document.text = text;
    host.document.version++;
    host.session.onDocumentChange([
      { start: { line: 0, character: 0 }, end: { line: 0, character: 0 }, text: "" },
    ]);
    await settle();
    return { host, editor, settle };
  }
  it("resyncs when only one line differs and the line count is the same (a single line, no newline)", async () => {
    const { host, editor } = await drift(`silent ${SAMPLE}`);
    expect(host.resyncs).toBe(1);
    expect(editor.view?.state.doc.toString()).toBe(host.text);
    editor.destroy();
  });
  it("never types over a different text: the next page edit lands where the page typed it", async () => {
    const { host, editor, settle } = await drift(`silent ${SAMPLE}`);
    const view = editor.view;
    if (!view) throw new Error("no view");
    // Where the document and the page disagree: the first line.
    view.dispatch({ changes: { from: 1, insert: "Y" } });
    await settle();
    expect(view.state.doc.toString()).toBe(host.text);
    expect(host.text.startsWith("sYilent ---")).toBe(true);
    editor.destroy();
  });
  it("compares the whole text when two events arrive in one tick and the first is not mirrored", async () => {
    const { host, editor, settle } = open(SAMPLE);
    await settle();
    host.document.text = `silent ${SAMPLE}`;
    host.document.version++;
    host.session.onDocumentChange([
      { start: { line: 0, character: 0 }, end: { line: 0, character: 0 }, text: "" },
    ]);
    // The second event is a real change on a later line, so a line compare of it alone would pass.
    const at = host.document.text.indexOf("third");
    host.document.text = `${host.document.text.slice(0, at)}X${host.document.text.slice(at)}`;
    host.document.version++;
    const line = host.document.text.slice(0, at).split("\n").length - 1;
    host.session.onDocumentChange([
      { start: { line, character: 0 }, end: { line, character: 0 }, text: "X" },
    ]);
    await settle();
    expect(host.resyncs).toBe(1);
    expect(editor.view?.state.doc.toString()).toBe(host.text);
    editor.destroy();
  });
  it("compares the whole text once the document is quiet, and before a save", async () => {
    const { host, editor, settle } = open(SAMPLE);
    await settle();
    // A change the host never heard of, on a line no event touches.
    host.document.text = SAMPLE.replace("third paragraph", "THIRD paragraph");
    host.document.version++;
    const before = host.resyncs;
    await host.session.flush(50);
    expect(host.resyncs).toBe(before + 1);
    expect(editor.view?.state.doc.toString()).toBe(host.text);
    editor.destroy();
  });
});

describe("a slow request does not hold up typing (#422)", () => {
  it("takes a push while a request is still being answered", async () => {
    let release: () => void = () => undefined;
    const slow = new Promise<void>((r) => {
      release = r;
    });
    const host = new SimHost(SAMPLE, {
      answer: async () => {
        await slow;
        return { method: "hover", html: [] };
      },
    });
    const parent = document.createElement("div");
    document.body.append(parent);
    const editor = createFwmdEditor(parent, (m) => void host.receive(m), { pushDelayMs: 0 });
    host.toWeb = (m) => queueMicrotask(() => editor.receive(m));
    await new Promise((r) => setTimeout(r, 20));
    void host.receive({ type: "request", id: 99, request: { method: "queries" } });
    editor.view?.dispatch({ changes: { from: 0, insert: "X" }, selection: { anchor: 1 } });
    await new Promise((r) => setTimeout(r, 50));
    expect(host.text).toBe(`X${SAMPLE}`);
    release();
    editor.destroy();
  });
});

describe("requests and pushes keep their order where it matters (#422)", () => {
  it("an editing request (runAction) goes through the chain: both edits land, no reset, texts equal", async () => {
    for (const delay of [0, 5, 20, 39, 41, 60]) {
      const host: SimHost = new SimHost(SAMPLE, {
        applyDelayMs: 40,
        answer: async () => {
          await new Promise((r) => setTimeout(r, delay));
          host.externalEdit([
            { start: { line: 8, character: 0 }, end: { line: 8, character: 6 }, text: "SECOND" },
          ]);
          return { method: "runAction", done: true };
        },
      });
      const parent = document.createElement("div");
      document.body.append(parent);
      const editor = createFwmdEditor(parent, (m) => void host.receive(m), { pushDelayMs: 0 });
      host.toWeb = (m) => queueMicrotask(() => editor.receive(m));
      await new Promise((r) => setTimeout(r, 30));
      void host.receive({ type: "request", id: 1, request: { method: "runAction", index: 0 } });
      const v = editor.view;
      if (!v) throw new Error("no view");
      v.dispatch({ changes: { from: v.state.doc.line(10).to, insert: "Z" } });
      await new Promise((r) => setTimeout(r, 10));
      v.dispatch({ changes: { from: v.state.doc.line(10).to, insert: "Y" } });
      await new Promise((r) => setTimeout(r, 400));
      expect(v.state.doc.toString()).toBe(host.text);
      expect(host.session.authority?.text).toBe(host.text);
      expect(host.text).toContain("SECOND paragraph");
      expect(host.text).toContain("third paragraphZY");
      editor.destroy();
    }
  });

  it("a labels reply the host read before a push the page has not confirmed is not taken, and is asked again", async () => {
    let calls = 0;
    let armed = false;
    const host = new SimHost(SAMPLE, {
      applyDelayMs: 900,
      answer: async (r) => {
        if (r.method !== "labels") return { method: "hover", html: [] };
        if (!armed) return { method: "labels", current: true, labels: [] };
        calls++;
        return {
          method: "labels",
          current: true,
          labels: [{ line: 0, label: calls === 1 ? "STALE" : "FRESH" }],
        };
      },
    });
    const parent = document.createElement("div");
    document.body.append(parent);
    const editor = createFwmdEditor(parent, (m) => void host.receive(m), { pushDelayMs: 0 });
    host.toWeb = (m) => queueMicrotask(() => editor.receive(m));
    await new Promise((r) => setTimeout(r, 100));
    armed = true;
    const v = editor.view;
    if (!v) throw new Error("no view");
    // The push is on its way (900 ms) when the page's 800 ms label timer asks: that reply is for the text before it.
    v.dispatch({ changes: { from: 0, insert: "X\n" } });
    await new Promise((r) => setTimeout(r, 850));
    expect(calls).toBe(1);
    expect(v.state.field(glossLabels).get(0)).toBeUndefined();
    await new Promise((r) => setTimeout(r, 1500));
    expect(calls).toBeGreaterThan(1);
    expect(v.state.field(glossLabels).get(0)).toBe("FRESH");
    editor.destroy();
  });
});

// #263 slice 2: list bullets, pictures and custom-style fences in the live preview. The text is never changed by drawing.
import { deleteCharBackward, deleteCharForward, history, undo } from "@codemirror/commands";
import { EditorState, type StateCommand } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { liveConfig } from "./config.ts";
import { buildDecorations, focused, setFocused } from "./decorations.ts";
import { fwmdMarkdown } from "./lezer.ts";
import { pictureLookup } from "./picture.ts";
import type { PictureLookup } from "./widgets.tsx";

const ROOT = "https://file+.vscode-resource.example/ws/";
/** The host's answer: the file under ROOT, or a note for a path it refuses. */
const host: PictureLookup = async (path) =>
  path.includes("secret")
    ? { note: "Picture not shown: outside the workspace." }
    : path.includes("gone")
      ? { note: `Picture not found: ${path}` }
      : { uri: `${ROOT}${path.split("/").map(encodeURIComponent).join("/")}` };

function stateOf(doc: string, caret = 0, lookup: PictureLookup | null = host): EditorState {
  let state = EditorState.create({
    doc,
    selection: { anchor: caret },
    extensions: [focused, liveConfig, fwmdMarkdown(), lookup ? pictureLookup.of(lookup) : []],
  });
  state = state.update({ effects: setFocused.of(true) }).state;
  return state;
}

interface Found {
  from: number;
  to: number;
  widget?: unknown;
  cls?: string;
}
function decos(state: EditorState): Found[] {
  const out: Found[] = [];
  buildDecorations(state).set.between(0, state.doc.length, (from, to, d) => {
    out.push({ from, to, widget: d.spec.widget, cls: d.spec.class });
  });
  return out;
}
/** The decorations whose widget draws a DOM node with this class (the widgets are told apart by what they draw). */
const drawn = (found: Found[], cls: string) =>
  found.filter((f) => {
    const w = f.widget as { toDOM?: () => HTMLElement } | undefined;
    return w?.toDOM?.().classList.contains(cls);
  });
const htmlOf = (f: Found | undefined): HTMLElement =>
  ((f as Found).widget as { toDOM(): HTMLElement }).toDOM();
const BULLET = "cm-fw-bullet";
const HIDDEN = "cm-fw-fence-hidden";
const PICTURE = "cm-fw-picture";

describe("list bullets", () => {
  const doc = "Intro\n\n- one\n- two\n* three\n1. four\n";
  it("draws -, * and + as bullets off the caret's line and leaves numbers", () => {
    const found = decos(stateOf(doc, 0));
    expect(drawn(found, BULLET).map((f) => doc.slice(f.from, f.to))).toEqual(["-", "-", "*"]);
  });
  it("shows the marker as source, dimmed, on the caret's line", () => {
    const at = doc.indexOf("- two") + 3;
    const found = decos(stateOf(doc, at));
    expect(drawn(found, BULLET)).toHaveLength(2);
    expect(
      found.some(
        (f) =>
          f.cls === "cm-fw-syntax" &&
          doc.slice(f.from, f.to) === "-" &&
          f.from === doc.indexOf("- two"),
      ),
    ).toBe(true);
  });
  it("never changes the text", () => {
    const state = stateOf(doc, 0);
    decos(state);
    expect(state.doc.toString()).toBe(doc);
  });
});

describe("pictures", () => {
  const doc =
    "Intro\n\n![A hut by the river](pictures/hut.jpg){guid=1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9}\n\nafter\n";
  /** The widget's DOM once the host has answered. */
  const settled = async (f: Found | undefined) => {
    const dom = htmlOf(f);
    await new Promise((r) => setTimeout(r, 0));
    return dom;
  };
  it("draws a local picture as an image widget with its alt text, covering the attribute block", async () => {
    const [w] = drawn(decos(stateOf(doc, 0)), PICTURE);
    expect(w).toBeDefined();
    const img = (await settled(w)).querySelector("img");
    expect(img?.getAttribute("alt")).toBe("A hut by the river");
    expect(img?.getAttribute("src")).toBe(`${ROOT}pictures/hut.jpg`);
    expect(doc.slice(w?.from, w?.to)).toBe(
      "![A hut by the river](pictures/hut.jpg){guid=1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9}",
    );
  });
  it("shows the source on the caret's line", () => {
    expect(drawn(decos(stateOf(doc, doc.indexOf("hut.jpg"))), PICTURE)).toHaveLength(0);
  });
  it.each([
    "https://example.org/hut.jpg",
    "http://example.org/hut.jpg",
    "//example.org/hut.jpg",
    "file:///etc/passwd",
    "data:image/png;base64,AAAA",
    "C:\\Users\\x\\hut.png",
  ])("never draws %s (nothing remote or absolute is fetched)", (url) => {
    const d = `Intro\n\n![x](${url})\n\nafter\n`;
    expect(drawn(decos(stateOf(d, 0)), PICTURE)).toHaveLength(0);
  });
  it("draws nothing when the host cannot locate files", () => {
    expect(drawn(decos(stateOf(doc, 0, null)), PICTURE)).toHaveLength(0);
  });
  it("asks the host for the path as written, a leading slash and an angle-bracket path included", async () => {
    const asked: string[] = [];
    const spy: PictureLookup = async (p) => {
      asked.push(p);
      return host(p);
    };
    const d = "Intro\n\n![](/files/pictures/hut.jpg)\n\n![b](<my pics/a b.png>)\n";
    const found = drawn(decos(stateOf(d, 0, spy)), PICTURE);
    const srcs = await Promise.all(
      found.map(async (f) => (await settled(f)).querySelector("img")?.getAttribute("src")),
    );
    expect([...new Set(asked)]).toEqual(["files/pictures/hut.jpg", "my pics/a b.png"]);
    expect(srcs).toEqual([`${ROOT}files/pictures/hut.jpg`, `${ROOT}my%20pics/a%20b.png`]);
  });
  it("shows the host's note for a picture it refuses (outside the workspace) and draws no image", async () => {
    const d = "Intro\n\n![Secret](../../outside/secret.png)\n";
    const [w] = drawn(decos(stateOf(d, 0)), PICTURE);
    const dom = await settled(w);
    expect(dom.querySelector("img")).toBeNull();
    expect(dom.textContent).toBe("Picture not shown: outside the workspace. (Secret)");
  });
  it("says a missing file is not found, and a failed load too", async () => {
    const [gone] = drawn(decos(stateOf("Intro\n\n![A hut](<p/gone.jpg>)\n", 0)), PICTURE);
    expect((await settled(gone)).textContent).toBe("Picture not found: p/gone.jpg (A hut)");
    const [bad] = drawn(decos(stateOf("Intro\n\n![A hut](h.jpg)\n", 0)), PICTURE);
    const dom = await settled(bad);
    dom.querySelector("img")?.dispatchEvent(new Event("error"));
    expect(dom.textContent).toBe("Picture not found: h.jpg (A hut)");
  });
});

describe("custom-style divs", () => {
  const doc =
    "Intro\n\n::: {custom-style=Quote}\nA quoted line.\n:::\n\n::: {lang=ar dir=rtl}\nx\n:::\n";
  it("hides the fences of a styled div and keeps a language div's dimmed", () => {
    const found = decos(stateOf(doc, 0));
    const hidden = drawn(found, HIDDEN).map((f) => doc.slice(f.from, f.to));
    expect(hidden).toEqual(["::: {custom-style=Quote}", ":::"]);
    expect(found.filter((f) => f.cls === "cm-fw-div-src")).toHaveLength(2);
  });
  it("reveals a fence on the caret's line, like other markup", () => {
    const found = decos(stateOf(doc, doc.indexOf("custom-style") + 2));
    expect(drawn(found, HIDDEN).map((f) => doc.slice(f.from, f.to))).toEqual([":::"]);
  });
  it("hides both fences while the page has no focus (no source line shows)", () => {
    const state = stateOf(doc, 0).update({ effects: setFocused.of(false) }).state;
    expect(drawn(decos(state), HIDDEN)).toHaveLength(2);
  });
  it("labels the opening fence with the style's name, once, and not the closing one (#414)", () => {
    const found = drawn(decos(stateOf(doc, 0)), HIDDEN);
    const labels = found.map((f) => htmlOf(f).textContent);
    expect(labels).toEqual(["Quote", ""]);
    const open = htmlOf(found[0]);
    expect(open.classList.contains("cm-fw-fence-label")).toBe(true);
    // A screen reader reads it; the closing fence stays hidden from it.
    expect(open.getAttribute("aria-hidden")).toBeNull();
    expect(open.getAttribute("aria-label")).toBe("Style: Quote");
    expect(htmlOf(found[1]).getAttribute("aria-hidden")).toBe("true");
  });
  it("reads a quoted name with spaces, and never puts the label in the text", () => {
    const text = 'A\n\n::: {custom-style="Block Quote" lang=en}\nx\n:::\n';
    const state = stateOf(text, 0);
    expect(htmlOf(drawn(decos(state), HIDDEN)[0]).textContent).toBe("Block Quote");
    expect(state.doc.toString()).toBe(text);
  });
  it("shows no label while the caret is on the fence line (the source shows instead)", () => {
    const found = drawn(decos(stateOf(doc, doc.indexOf("custom-style") + 2)), HIDDEN);
    expect(found.map((f) => htmlOf(f).textContent)).toEqual([""]);
  });
});

describe("Backspace and Delete next to a hidden fence", () => {
  const doc = "Intro\n\n::: {custom-style=Quote}\nA quoted line.\n:::\n\nAfter\n";
  const open = doc.indexOf("::: {custom");
  const body = doc.indexOf("A quoted");
  const close = doc.indexOf("\n:::\n") + 1;
  const after = doc.indexOf("After");

  /** The same keys on the live state and on a plain state with no preview: the text must be identical. */
  // These two read only the state, which is all a StateCommand is; their declared type asks for a view.
  const back = deleteCharBackward as unknown as StateCommand;
  const forward = deleteCharForward as unknown as StateCommand;
  const keys: [string, number, StateCommand][] = [
    ["Backspace at the start of the line under the opening fence", body, back],
    ["Delete at the end of the line above the opening fence", open - 1, forward],
    ["Backspace at the start of the opening fence's line", open, back],
    ["Delete at the end of the opening fence's line", body - 1, forward],
    ["Delete at the end of the line above the closing fence", close - 1, forward],
    ["Backspace at the start of the closing fence's line", close, back],
    ["Delete at the end of the closing fence's line", close + 3, forward],
    ["Backspace at the start of the line under the closing fence", after, back],
  ];
  const run = (state: EditorState, cmd: StateCommand): EditorState => {
    let out = state;
    cmd({ state, dispatch: (tr) => (out = tr.state) });
    return out;
  };

  it.each(keys)(
    "%s edits the text as a plain text editor does, and undo restores it",
    (_n, at, cmd) => {
      const live = stateOf(doc, at).update({ selection: { anchor: at } }).state;
      const withHistory = EditorState.create({
        doc,
        selection: { anchor: at },
        extensions: [history(), focused, liveConfig, fwmdMarkdown(), pictureLookup.of(host)],
      });
      const plain = run(EditorState.create({ doc, selection: { anchor: at } }), cmd);
      const typed = run(live, cmd);
      expect(typed.doc.toString()).toBe(plain.doc.toString());
      expect(typed.selection.main.head).toBe(plain.selection.main.head);
      // The preview rebuilds on the new text without error, and the text is still the text.
      decos(typed);
      const edited = run(withHistory, cmd);
      expect(edited.doc.toString()).toBe(plain.doc.toString());
      expect(run(edited, undo).doc.toString()).toBe(doc);
    },
  );
});

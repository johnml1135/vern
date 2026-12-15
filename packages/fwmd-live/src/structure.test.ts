// #263 slice 2: list bullets, pictures and custom-style fences in the live preview. The text is never changed by drawing.
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, type LiveConfig, liveConfig, setLiveConfig } from "./config.ts";
import { buildDecorations, focused, setFocused } from "./decorations.ts";
import { fwmdMarkdown } from "./lezer.ts";

const ROOTS = [
  "https://file+.vscode-resource.example/doc/",
  "https://file+.vscode-resource.example/ws/",
];

function stateOf(doc: string, caret = 0, roots = ROOTS): EditorState {
  let state = EditorState.create({
    doc,
    selection: { anchor: caret },
    extensions: [focused, liveConfig, fwmdMarkdown()],
  });
  state = state.update({
    effects: [
      setFocused.of(true),
      setLiveConfig.of({ ...DEFAULT_CONFIG, imageRoots: roots } as LiveConfig),
    ],
  }).state;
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
  it("draws a local picture as an image widget with its alt text, covering the attribute block", () => {
    const [w] = drawn(decos(stateOf(doc, 0)), PICTURE);
    expect(w).toBeDefined();
    const img = htmlOf(w).querySelector("img");
    expect(img?.getAttribute("alt")).toBe("A hut by the river");
    expect(img?.getAttribute("src")).toBe(`${ROOTS[0]}pictures/hut.jpg`);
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
  it("draws nothing when the host named no folder", () => {
    expect(drawn(decos(stateOf(doc, 0, [])), PICTURE)).toHaveLength(0);
  });
  it("reads a leading slash as relative to the folders, and an angle-bracket path with spaces", () => {
    const d = "Intro\n\n![](/files/pictures/hut.jpg)\n\n![b](<my pics/a b.png>)\n";
    const srcs = drawn(decos(stateOf(d, 0)), PICTURE).map((f) =>
      htmlOf(f).querySelector("img")?.getAttribute("src"),
    );
    expect(srcs).toEqual([`${ROOTS[0]}files/pictures/hut.jpg`, `${ROOTS[0]}my%20pics/a%20b.png`]);
  });
  it("tries the next folder when one fails and then says the picture is not found", () => {
    const d = "Intro\n\n![A hut](<p/h u.jpg>)\n";
    const [w] = drawn(decos(stateOf(d, 0)), PICTURE);
    const dom = htmlOf(w);
    const img = dom.querySelector("img");
    img?.dispatchEvent(new Event("error"));
    expect(img?.getAttribute("src")).toBe(`${ROOTS[1]}p/h%20u.jpg`);
    img?.dispatchEvent(new Event("error"));
    expect(dom.textContent).toContain("Picture not found: p/h u.jpg");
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
});

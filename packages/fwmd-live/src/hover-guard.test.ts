import { describe, expect, it } from "vitest";
import { guardPosAtCoords, sanitizeHoverHtml } from "./hover-guard.ts";

describe("guardPosAtCoords (the hover's posAtCoords TypeError)", () => {
  const throwing = () => {
    const calls: (boolean | undefined)[] = [];
    return {
      calls,
      view: {
        posAtCoords(_c: { x: number; y: number }, precise?: boolean): number | null {
          calls.push(precise);
          throw new TypeError("Cannot read properties of null (reading 'length')");
        },
      },
    };
  };

  it("answers 'no position' when CodeMirror throws for the hover", () => {
    const { view } = throwing();
    // Red without the guard: this call throws, as the hover timer's did in 1 of 9 rests.
    expect(() => view.posAtCoords({ x: 1, y: 2 })).toThrow(TypeError);
    guardPosAtCoords(view);
    expect(view.posAtCoords({ x: 1, y: 2 })).toBeNull();
  });

  it("leaves a selection drag (precise: false) exactly as CodeMirror answers it", () => {
    const { view, calls } = throwing();
    guardPosAtCoords(view);
    expect(() => view.posAtCoords({ x: 1, y: 2 }, false)).toThrow(TypeError);
    expect(calls).toEqual([false]);
  });

  it("passes a real answer through", () => {
    const view = { posAtCoords: (_c: { x: number; y: number }): number | null => 42 };
    guardPosAtCoords(view);
    expect(view.posAtCoords({ x: 0, y: 0 })).toBe(42);
  });
});

describe("sanitizeHoverHtml", () => {
  const text = (html: string) => {
    const box = document.createElement("div");
    box.append(sanitizeHoverHtml(html));
    return box;
  };

  it("keeps the analysis table, emphasis, code and https links", () => {
    const box = text(
      '<p><strong>taga</strong> <code>ga</code> <a href="https://example.org/x">entry</a></p><table><tr><td>PL</td><td>hands</td></tr></table>',
    );
    expect(box.querySelector("strong")?.textContent).toBe("taga");
    expect(box.querySelector("a")?.getAttribute("href")).toBe("https://example.org/x");
    expect(box.querySelectorAll("td")).toHaveLength(2);
  });

  it("drops script, style, forms, frames, images and base, with their content", () => {
    const box = text(
      '<p>ok</p><script>alert(1)</script><style>body{display:none}</style><form action="https://evil"><input name=a><button>go</button></form><iframe src="https://evil"></iframe><img src="https://evil/x.png"><base href="https://evil/">',
    );
    expect(box.textContent).toBe("ok");
    expect(box.innerHTML).toBe("<p>ok</p>");
  });

  it("drops event handlers, style attributes and non-http links", () => {
    const box = text(
      '<p onclick="x()" style="position:fixed;inset:0">a</p><a href="command:workbench.action.quit">q</a><a href="javascript:x()">j</a><a href="vscode://x">v</a>',
    );
    expect(box.querySelector("p")?.getAttributeNames()).toEqual([]);
    for (const a of Array.from(box.querySelectorAll("a")))
      expect(a.hasAttribute("href")).toBe(false);
  });

  it("makes a link open outside and never leak the opener", () => {
    const box = text('<a href="http://example.org">x</a>');
    const a = box.querySelector("a");
    expect(a?.getAttribute("rel")).toBe("noreferrer noopener");
  });

  it("unwraps a tag the hover does not render and keeps its text", () => {
    const box = text(
      "<marquee>a</marquee><details open><summary>b</summary>c</details><x$y>d</x$y><p>e</p>",
    );
    expect(box.innerHTML).toBe("abcd<p>e</p>");
  });

  it("does not let a foreign hover name the page's own CSS classes", () => {
    const box = text('<p class="cm-tooltip cm-lintRange">a</p><code class="language-x">b</code>');
    expect(box.innerHTML).toBe("<p>a</p><code>b</code>");
  });
});

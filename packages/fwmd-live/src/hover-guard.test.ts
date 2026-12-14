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

  // One case per rule of the allow-list in hover-guard.ts (#288), allowed and refused.
  const html = (h: string) => text(h).innerHTML;

  it.each([
    "p",
    "strong",
    "em",
    "b",
    "i",
    "code",
    "pre",
    "span",
    "div",
    "ul",
    "ol",
    "blockquote",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
  ])("keeps <%s>", (tag) => {
    expect(html(`<${tag}>a</${tag}>`)).toBe(`<${tag}>a</${tag}>`);
  });

  it("keeps lists, br and hr, and the table tags in their places", () => {
    expect(html("<ul><li>a</li></ul>")).toBe("<ul><li>a</li></ul>");
    expect(html("a<br>b<hr>")).toBe("a<br>b<hr>");
    expect(
      html("<table><thead><tr><th>h</th></tr></thead><tbody><tr><td>d</td></tr></tbody></table>"),
    ).toBe("<table><thead><tr><th>h</th></tr></thead><tbody><tr><td>d</td></tr></tbody></table>");
  });

  it.each([
    "script",
    "form",
    "button",
    "style",
    "template",
    "noscript",
    "iframe",
    "object",
    "textarea",
    "select",
    "svg",
    "math",
    "title",
    "audio",
    "video",
    "canvas",
    "dialog",
  ])("drops <%s> with its content", (tag) => {
    expect(html(`<p>ok</p><${tag}>secret</${tag}>`)).toBe("<p>ok</p>");
  });

  it.each(["small", "sup", "sub", "u", "s", "mark", "kbd", "abbr", "font", "center"])(
    "unwraps <%s>: its text stays (<small> is deliberately not on the list; the hover table's labels read as plain text)",
    (tag) => {
      expect(html(`<p>x<${tag}>a</${tag}>y</p>`)).toBe("<p>xay</p>");
    },
  );

  it.each(["input", "img", "link", "meta", "base", "embed"])("drops the void <%s>", (tag) => {
    expect(html(`<p>ok</p><${tag} src="https://evil/x" href="https://evil/x">`)).toBe("<p>ok</p>");
  });

  it("drops an SVG with its content, so an xlink:href inside it never loads", () => {
    const box = text(
      '<p>ok</p><svg><a xlink:href="https://evil/x"><text>t</text></a><image xlink:href="https://evil/i.png"></image><use xlink:href="data:image/svg+xml,x"></use></svg>',
    );
    expect(box.innerHTML).toBe("<p>ok</p>");
    expect(box.querySelector("[href],[xlink\\:href]")).toBeNull();
  });

  it("drops xlink:href on an element it does keep", () => {
    const box = text(
      '<a xlink:href="https://evil/x" href="https://ok/">a</a><span xlink:href="https://evil/y">b</span>',
    );
    expect(box.querySelector("a")?.getAttributeNames().sort()).toEqual(["href", "rel", "target"]);
    expect(box.querySelector("span")?.getAttributeNames()).toEqual([]);
  });

  it("drops srcset and src from every element, and an img with its content", () => {
    const box = text(
      '<p>ok</p><img srcset="https://evil/a.png 2x" src="https://evil/a.png"><picture><source srcset="https://evil/b.png"><img srcset="https://evil/c.png"></picture><a href="https://ok/" srcset="https://evil/d.png" src="https://evil/e.png">a</a><td srcset="x">t</td>',
    );
    expect(box.innerHTML).not.toMatch(/srcset|src=|evil\/[a-e]\.png/);
    expect(box.querySelector("a")?.getAttributeNames().sort()).toEqual(["href", "rel", "target"]);
  });

  it.each([
    "data:text/html,<script>alert(1)</script>",
    "data:image/png;base64,AAAA",
    "DATA:text/html,x",
    " data:text/html,x",
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "command:workbench.action.quit",
    "vscode://x",
    "file:///etc/passwd",
    "//evil/x",
    "/relative",
    "#frag",
  ])("drops an <a> href of %s", (href) => {
    const a = text(`<a href="${href}">a</a>`).querySelector("a");
    expect(a?.hasAttribute("href")).toBe(false);
    expect(a?.textContent).toBe("a");
  });

  it.each([
    "http://example.org/x",
    "https://example.org/x",
    "HTTPS://example.org/x",
    "  https://example.org/x  ",
  ])("keeps an <a> href of %s", (href) => {
    expect(text(`<a href="${href}">a</a>`).querySelector("a")?.getAttribute("href")).toBe(
      href.trim(),
    );
  });

  it("takes href on an <a> only: a data: or https href on any other element goes", () => {
    const box = text('<span href="https://ok/">a</span><p href="data:x">b</p>');
    expect(box.querySelector("span")?.getAttributeNames()).toEqual([]);
    expect(box.querySelector("p")?.getAttributeNames()).toEqual([]);
  });

  it("keeps title, lang and dir, and colspan, rowspan and align on cells only", () => {
    const box = text(
      '<p title="t" lang="ta" dir="rtl" colspan="2" align="left">a</p><table><tr><td colspan="2" rowspan="3" align="right" title="x" width="9" bgcolor="red">c</td></tr></table>',
    );
    expect(box.querySelector("p")?.getAttributeNames().sort()).toEqual(["dir", "lang", "title"]);
    expect(box.querySelector("td")?.getAttributeNames().sort()).toEqual([
      "align",
      "colspan",
      "rowspan",
      "title",
    ]);
  });

  it("drops style, class, id, data-* and every on* attribute", () => {
    const box = text(
      '<p style="x:y" class="c" id="i" data-code="z" onmouseover="x()" onerror="y()" formaction="z" ping="p">a</p>',
    );
    expect(box.querySelector("p")?.getAttributeNames()).toEqual([]);
  });

  it("keeps the text of a script-looking string that is only text", () => {
    expect(html("&lt;script&gt;alert(1)&lt;/script&gt;")).toBe(
      "&lt;script&gt;alert(1)&lt;/script&gt;",
    );
  });
});

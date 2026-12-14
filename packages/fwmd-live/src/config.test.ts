import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, effectiveConfig, liveConfig, setLiveConfig } from "./config.ts";
import { divLook, spanLook } from "./spans.ts";

const stateOf = (doc: string, host = DEFAULT_CONFIG) =>
  EditorState.create({ doc, extensions: [liveConfig.init(() => host)] });

const FRONT = `---
fwmd: 1
vernacular: "ta"
writing-systems:
  ta:
    font: "Noto Sans Tamil"
    direction: ltr
  ar:
    font: "Scheherazade New"
    direction: rtl
---

Text [x]{.v}
`;

describe("the document's own front matter", () => {
  it("supplies the writing systems and the vernacular the host does not know", () => {
    const cfg = effectiveConfig(stateOf(FRONT));
    expect(cfg.vernacular).toBe("ta");
    expect(cfg.writingSystems.ta?.font).toBe("Noto Sans Tamil");
    expect(cfg.writingSystems.ar?.direction).toBe("rtl");
  });

  it("is what a vernacular span is drawn with: font, language, direction", () => {
    const look = spanLook("{.v}", effectiveConfig(stateOf(FRONT)));
    expect(look.style).toContain('font-family:"Noto Sans Tamil"');
    expect(look.lang).toBe("ta");
    expect(spanLook("{lang=ar}", effectiveConfig(stateOf(FRONT))).dir).toBe("rtl");
  });

  it("falls back to the host's writing systems when the file names none", () => {
    const host = {
      ...DEFAULT_CONFIG,
      vernacular: "qaa",
      writingSystems: { qaa: { direction: "ltr" as const, font: "Doulos SIL" } },
    };
    const cfg = effectiveConfig(stateOf("---\nfwmd: 1\n---\n\n[x]{.v}\n", host));
    expect(cfg.writingSystems.qaa?.font).toBe("Doulos SIL");
    expect(cfg.vernacular).toBe("qaa");
  });

  it("falls back to the editor font when nothing names a font", () => {
    const look = spanLook("{.v}", effectiveConfig(stateOf("no front matter [x]{.v}\n")));
    expect(look.style).not.toContain("font-family");
    expect(look.classes).toContain("cm-fw-v");
  });

  it("keeps a family from the file ahead of nothing, and the stack ends in the editor font", () => {
    const look = spanLook("{lang=ar}", effectiveConfig(stateOf(FRONT)));
    expect(look.style).toContain('"Scheherazade New",var(--vscode-editor-font-family),monospace');
  });

  it("draws a lang div's lines in its language, an explicit dir beating the front matter (FWMD R-L1-1, R-L1-9)", () => {
    const cfg = effectiveConfig(stateOf(FRONT));
    const rtl = divLook("{lang=ar dir=rtl}", cfg);
    expect(rtl.lang).toBe("ar");
    expect(rtl.dir).toBe("rtl");
    expect(rtl.style).toContain("Scheherazade New");
    // The front matter says ar is rtl; the div says ltr and wins.
    expect(divLook("{lang=ar dir=ltr}", cfg).dir).toBe("ltr");
    // A tag is matched without regard to case (R-L1-11).
    expect(divLook("{lang=AR}", cfg).dir).toBe("rtl");
  });

  it("reads .a as the front matter's analysis tag", () => {
    const cfg = effectiveConfig(stateOf('---\nfwmd: 1\nanalysis: "en"\n---\n\n[x]{.a}\n'));
    expect(spanLook("{.a}", cfg).lang).toBe("en");
  });

  it("follows a settings change from the host", () => {
    const state = stateOf(FRONT);
    const next = state.update({
      effects: setLiveConfig.of({ ...DEFAULT_CONFIG, analysis: "fr" }),
    }).state;
    expect(effectiveConfig(next).analysis).toBe("fr");
    expect(effectiveConfig(next).writingSystems.ta?.font).toBe("Noto Sans Tamil");
  });
});

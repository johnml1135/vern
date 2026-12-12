import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, effectiveConfig, liveConfig, setLiveConfig } from "./config.ts";
import { spanLook } from "./spans.ts";

const stateOf = (doc: string, host = DEFAULT_CONFIG) =>
  EditorState.create({ doc, extensions: [liveConfig.init(() => host)] });

const FRONT = `---
fwmd: 1
vernacular: "ta"
writingSystems:
  ta:
    lang: "ta"
    dir: "ltr"
    font: "Noto Sans Tamil"
  ar:
    lang: "ar"
    dir: "rtl"
    font: "Scheherazade New"
---

Text [x]{.v}
`;

describe("the document's own front matter", () => {
  it("supplies the writing systems and the vernacular the host does not know", () => {
    const cfg = effectiveConfig(stateOf(FRONT));
    expect(cfg.vernacular).toBe("ta");
    expect(cfg.writingSystems.ta?.font).toBe("Noto Sans Tamil");
    expect(cfg.writingSystems.ar?.dir).toBe("rtl");
  });

  it("is what a vernacular span is drawn with: font, language, direction", () => {
    const look = spanLook("{.v}", effectiveConfig(stateOf(FRONT)));
    expect(look.style).toContain('font-family:"Noto Sans Tamil"');
    expect(look.lang).toBe("ta");
    expect(spanLook("{ws=ar}", effectiveConfig(stateOf(FRONT))).dir).toBe("rtl");
  });

  it("falls back to the host's writing systems when the file names none", () => {
    const host = {
      ...DEFAULT_CONFIG,
      vernacular: "qaa",
      writingSystems: { qaa: { lang: "qaa", dir: "ltr" as const, font: "Doulos SIL" } },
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
    const look = spanLook("{ws=ar}", effectiveConfig(stateOf(FRONT)));
    expect(look.style).toContain('"Scheherazade New",var(--vscode-editor-font-family),monospace');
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

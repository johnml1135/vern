import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONFIG,
  effectiveConfig,
  liveConfig,
  mergeWritingSystems,
  setLiveConfig,
} from "./config.ts";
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

describe("the standard's resolver draws a tag the Guide does not declare (#319)", () => {
  const cfg = effectiveConfig(stateOf("no front matter\n"));

  it("gives a Tamil span the script's font and a right-to-left tag its direction", () => {
    const ta = spanLook("{lang=ta}", cfg);
    expect(ta.style).toContain('font-family:"Noto Serif Tamil"');
    expect(ta.dir).toBe("ltr");
    const ar = spanLook("{lang=ar}", cfg);
    expect(ar.style).toContain('font-family:"Scheherazade New"');
    expect(ar.dir).toBe("rtl");
    expect(spanLook("{lang=ar-Latn}", cfg).dir).toBe("ltr");
    expect(spanLook("{lang=he}", cfg).dir).toBe("rtl");
  });

  it("gives a div the same font and direction", () => {
    const d = divLook("{lang=fa}", cfg);
    expect(d.dir).toBe("rtl");
    expect(d.style).toContain("Scheherazade New");
  });

  it("leaves a private-use tag with no font and no direction (nothing is known)", () => {
    const look = spanLook("{lang=x-private}", cfg);
    expect(look.style).not.toContain("font-family");
    expect(look.dir).toBeUndefined();
  });

  it("cleans a font name as the preview does", () => {
    const host = {
      ...DEFAULT_CONFIG,
      writingSystems: { ta: { font: "Evil\"; x:y {}(Font)'" } },
    };
    const look = spanLook("{lang=ta}", effectiveConfig(stateOf("x\n", host)));
    expect(look.style).toContain('font-family:"Evil x:y Font"');
  });

  it("lets the Guide's entry win a property and the project fill the rest", () => {
    const host = {
      ...DEFAULT_CONFIG,
      writingSystems: { ar: { font: "Project Naskh", direction: "rtl" as const } },
    };
    const doc = "---\nfwmd: 1\nwriting-systems:\n  AR:\n    name: Arabic\n---\n\nx\n";
    const merged = effectiveConfig(stateOf(doc, host));
    expect(merged.writingSystems).toEqual({
      AR: { name: "Arabic", font: "Project Naskh", direction: "rtl" },
    });
    expect(spanLook("{lang=ar}", merged).style).toContain('"Project Naskh"');
    expect(mergeWritingSystems({ a: { font: "F" } }, undefined)).toEqual({ a: { font: "F" } });
  });
});

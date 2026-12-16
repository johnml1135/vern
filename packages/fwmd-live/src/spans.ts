// What a bracketed span's attribute block means for painting: pure, so it is tested without a view.
import { decodeRefs, scanAttributes } from "@vern/fwmd";
import { cleanFontName } from "@vern/ui/guide-sanitise";
import { resolveWritingSystem } from "markdown-it-fwmd/ws";
import type { LiveConfig } from "./config.ts";

export interface SpanLook {
  /** CSS classes. */
  classes: string[];
  /** Inline CSS declarations. */
  style: string;
  lang?: string;
  dir?: "ltr" | "rtl";
}

const FERN = "var(--vscode-vern-vernacularForeground, #4f7942)";
const THEME =
  "var(--vscode-vern-vernacularThemeForeground, var(--vscode-gitDecoration-addedResourceForeground, #4f7942))";

/**
 * What a fenced div's attributes (`::: {lang=ar dir=rtl}`) mean for the lines inside it: the language, the direction
 * (an explicit `dir` beats the front matter's) and the writing system's font; none of a span's vernacular marks.
 */
export function divLook(
  attrs: string,
  cfg: LiveConfig,
): { lang?: string; dir?: "ltr" | "rtl"; style: string } {
  const look = spanLook(attrs, cfg);
  const font = /font-family:[^;]*/.exec(look.style)?.[0];
  const out: { lang?: string; dir?: "ltr" | "rtl"; style: string } = { style: font ?? "" };
  if (look.lang) out.lang = look.lang;
  if (look.dir) out.dir = look.dir;
  return out;
}

/** The look of `{...}` after a span: the writing system's font and direction, the vernacular marks, run properties. */
export function spanLook(attrs: string, cfg: LiveConfig): SpanLook {
  const block = scanAttributes(attrs, 0, attrs.length);
  const classes: string[] = ["cm-fw-span"];
  const css: string[] = [];
  let ws: string | undefined;
  let vernacular = false;
  let dir: "ltr" | "rtl" | undefined;
  for (const it of block.items) {
    if (it.kind === "class" && it.name === "v") {
      vernacular = true;
      ws ??= cfg.vernacular;
    } else if (it.kind === "class" && it.name === "a") {
      ws ??= cfg.analysis;
    } else if (it.kind === "pair" && it.name === "lang" && it.value !== undefined) {
      ws = decodeRefs(it.value);
    } else if (
      it.kind === "pair" &&
      it.name === "dir" &&
      (it.value === "ltr" || it.value === "rtl")
    ) {
      dir = it.value;
    } else if (it.kind === "pair" && it.value === "on") {
      if (it.name === "bold") css.push("font-weight:bold");
      else if (it.name === "italic") css.push("font-style:italic");
      else if (it.name === "underline") css.push("text-decoration:underline");
    } else if (it.kind === "pair" && it.name === "superscript") {
      css.push(`vertical-align:${it.value === "sub" ? "sub" : "super"};font-size:0.8em`);
    }
  }
  // The standard's own resolver (FWMD L1): the document's and the project's entry per property, then the script's
  // defaults. The font is named in CSS, so it is cleaned as the preview cleans it.
  const sys = ws ? resolveWritingSystem(ws, { "writing-systems": cfg.writingSystems }) : undefined;
  // A webview paints a font per span reliably, so "off" (the text editor's workaround setting) still shows the writing
  // system's own font; only a named family replaces it.
  const named = cfg.marks.font !== "off" && cfg.marks.font !== "" ? cfg.marks.font : undefined;
  const used = (vernacular ? named : undefined) ?? sys?.font;
  if (vernacular) {
    classes.push("cm-fw-v");
    const m = cfg.marks;
    if (m.color === "fern") css.push(`color:${FERN}`);
    else if (m.color === "theme") css.push(`color:${THEME}`);
    else if (m.color !== "none" && /^#[0-9a-fA-F]{6}$/.test(m.color)) css.push(`color:${m.color}`);
    if (m.bold) css.push("font-weight:bold");
    if (m.italic) css.push("font-style:italic");
    if (m.underline !== "none")
      css.push(`text-decoration:underline ${m.underline === "dotted" ? "dotted" : "solid"}`);
  }
  if (used)
    css.push(`font-family:"${cleanFontName(used)}",var(--vscode-editor-font-family),monospace`);
  const look: SpanLook = { classes, style: css.join(";") };
  if (ws) look.lang = ws;
  const direction = dir ?? sys?.direction;
  if (direction) look.dir = direction;
  return look;
}

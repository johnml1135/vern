import { readFile } from "node:fs/promises";
import { SaxesParser } from "saxes";

export interface LdmlInfo {
  rtl: boolean;
  /** Set only when `characterOrder` says so, so that "left-to-right" differs from "not declared". */
  direction?: "ltr" | "rtl";
  fontFamily?: string;
  exemplar?: string[];
  auxiliary?: string[];
  punctuation?: string[];
}

/** Reads the few LDML facts vern needs. Returns undefined when the file does not exist. */
export async function readLdml(path: string): Promise<LdmlInfo | undefined> {
  let xml: string;
  try {
    xml = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
  return parseLdml(xml);
}

export function parseLdml(xml: string): LdmlInfo {
  const parser = new SaxesParser();
  const stack: string[] = [];
  const info: LdmlInfo = { rtl: false };
  let text = "";
  let exemplarKind: string | undefined; // "main" | "auxiliary" | "punctuation"

  parser.on("opentag", (tag) => {
    stack.push(tag.name);
    text = "";
    if (tag.name === "exemplarCharacters") {
      const type = tag.attributes.type as string | undefined;
      exemplarKind = type === undefined ? "main" : type;
    } else if (tag.name === "sil:font" && info.fontFamily === undefined) {
      const types = ((tag.attributes.types as string | undefined) ?? "").split(/\s+/);
      const name = tag.attributes.name as string | undefined;
      if (name && types.includes("default")) info.fontFamily = name;
    }
  });
  parser.on("text", (t) => {
    text += t;
  });
  parser.on("closetag", (tag) => {
    if (tag.name === "characterOrder" && stack.at(-2) === "orientation") {
      const order = text.trim();
      info.rtl = order === "right-to-left";
      if (order === "right-to-left") info.direction = "rtl";
      else if (order === "left-to-right") info.direction = "ltr";
    } else if (tag.name === "exemplarCharacters" && exemplarKind) {
      const chars = expandExemplar(text);
      if (exemplarKind === "main") info.exemplar ??= chars;
      else if (exemplarKind === "auxiliary") info.auxiliary ??= chars;
      else if (exemplarKind === "punctuation") info.punctuation ??= chars;
      exemplarKind = undefined;
    }
    stack.pop();
    text = "";
  });
  parser.write(xml).close();
  return info;
}

/**
 * Expands a UnicodeSet-lite exemplar string such as `[a-zà {ng}]` to one string per element.
 * Handles ranges, `\uXXXX`, `\UXXXXXXXX`, backslash escapes and `{multi}` sequences; not full UnicodeSet.
 */
export function expandExemplar(set: string): string[] {
  let s = set.trim();
  if (s.startsWith("[")) s = s.slice(1);
  if (s.endsWith("]")) s = s.slice(0, -1);
  // Tokens: either a single code point or a {sequence}; remember if it was an escaped literal.
  const out: string[] = [];
  const chars = [...s];
  let i = 0;
  let prev: number | undefined;
  let range = false;
  const push = (cp: number): void => {
    if (range && prev !== undefined) {
      for (let c = prev + 1; c <= cp; c++) out.push(String.fromCodePoint(c));
      range = false;
      prev = undefined;
    } else {
      out.push(String.fromCodePoint(cp));
      prev = cp;
    }
  };
  while (i < chars.length) {
    const c = chars[i] as string;
    if (c === "\\") {
      const n = chars[i + 1];
      if (n === "u" || n === "U") {
        const len = n === "u" ? 4 : 8;
        const hex = chars.slice(i + 2, i + 2 + len).join("");
        push(Number.parseInt(hex, 16));
        i += 2 + len;
      } else if (n !== undefined) {
        push(n.codePointAt(0) as number);
        i += 2;
      } else i++;
    } else if (c === "{") {
      const end = chars.indexOf("}", i);
      if (end < 0) break;
      out.push(chars.slice(i + 1, end).join(""));
      prev = undefined;
      i = end + 1;
    } else if (c === "-" && prev !== undefined && i + 1 < chars.length) {
      range = true;
      i++;
    } else if (/\s/.test(c)) {
      i++;
    } else {
      push(c.codePointAt(0) as number);
      i++;
    }
  }
  return out;
}

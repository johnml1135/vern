import { createReadStream } from "node:fs";
import { SaxesParser } from "saxes";
import type { MultiStr, Run } from "./types.ts";

/** One field of an `<rt>` object, whichever of the fwdata shapes it had. */
export interface RawField {
  /** `<objsur guid>` targets, in order. */
  refs: string[];
  /** `<AUni ws>` text, or `<AStr ws>` runs joined. */
  multi: MultiStr;
  /** `<Uni>` values. */
  unis: string[];
  /** `<Str>` runs and `<AStr>` runs, with their ws. */
  runs: Run[];
  /** The `val` attribute of a self-closing scalar such as `<HomographNumber val="1"/>`. */
  val?: string;
  /** Attributes of the first `<Prop>` of a StyleRules field. */
  prop?: Record<string, string>;
}

export interface RawObject {
  cls: string;
  guid: string;
  ownerGuid?: string;
  fields: Map<string, RawField>;
}

/**
 * Streams a .fwdata and calls `onObject` for every `<rt>` whose class is in `classes`.
 * saxes does the tokenizing; objects of other classes are skipped without building anything.
 */
export async function readFwdata(
  path: string,
  classes: ReadonlySet<string>,
  onObject: (o: RawObject) => void,
  /** Read chunk size in bytes; tests shrink it to split tags and characters. */
  highWaterMark = 1 << 20,
): Promise<void> {
  const parser = new SaxesParser();
  let depth = 0;
  let obj: RawObject | undefined;
  let field: RawField | undefined;
  // Container for the text being collected: AUni, Uni or Run.
  let textKind: "AUni" | "Uni" | "Run" | undefined;
  let textWs = "";
  let text = "";
  // ws of the enclosing AStr, used when a Run carries no ws of its own.
  let astrWs = "";
  let inAStr = false;
  let runAttrs: Record<string, string> | undefined;

  parser.on("opentag", (tag) => {
    depth++;
    const name = tag.name;
    if (depth === 2 && name === "rt") {
      const cls = tag.attributes.class as string | undefined;
      if (cls && classes.has(cls)) {
        obj = {
          cls,
          guid: (tag.attributes.guid as string | undefined) ?? "",
          ownerGuid: tag.attributes.ownerguid as string | undefined,
          fields: new Map(),
        };
      }
      return;
    }
    if (!obj) return;
    if (depth === 3) {
      field = { refs: [], multi: {}, unis: [], runs: [] };
      const val = tag.attributes.val;
      if (typeof val === "string") field.val = val;
      obj.fields.set(name, field);
      return;
    }
    if (!field) return;
    switch (name) {
      case "Prop":
        if (!field.prop) field.prop = stringAttrs(tag.attributes);
        break;
      case "objsur": {
        const g = tag.attributes.guid;
        if (typeof g === "string") field.refs.push(g);
        break;
      }
      case "AUni":
        textKind = "AUni";
        textWs = (tag.attributes.ws as string | undefined) ?? "";
        text = "";
        break;
      case "Uni":
        textKind = "Uni";
        text = "";
        break;
      case "AStr":
        inAStr = true;
        astrWs = (tag.attributes.ws as string | undefined) ?? "";
        break;
      case "Run":
        textKind = "Run";
        textWs = (tag.attributes.ws as string | undefined) ?? astrWs;
        runAttrs = stringAttrs(tag.attributes, ["ws", "xml:space"]);
        text = "";
        break;
    }
  });

  parser.on("text", (t) => {
    if (textKind) text += t;
  });
  parser.on("cdata", (t) => {
    if (textKind) text += t;
  });

  parser.on("closetag", (tag) => {
    const name = tag.name;
    if (obj && field) {
      if (name === textKind) {
        if (textKind === "AUni") field.multi[textWs] = text;
        else if (textKind === "Uni") field.unis.push(text);
        else {
          field.runs.push({ ws: textWs, text, ...(runAttrs && { attrs: runAttrs }) });
          runAttrs = undefined;
          if (inAStr) field.multi[astrWs] = (field.multi[astrWs] ?? "") + text;
        }
        textKind = undefined;
      } else if (name === "AStr") {
        inAStr = false;
      }
    }
    if (depth === 3) field = undefined;
    if (depth === 2 && name === "rt" && obj) {
      onObject(obj);
      obj = undefined;
    }
    depth--;
  });

  let failure: Error | undefined;
  parser.on("error", (e) => {
    failure ??= e;
  });

  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(path, { encoding: "utf8", highWaterMark });
    stream.on("data", (chunk) => {
      try {
        parser.write(chunk as string);
      } catch (e) {
        stream.destroy();
        reject(e);
      }
      if (failure) {
        stream.destroy();
        reject(failure);
      }
    });
    stream.on("error", reject);
    stream.on("end", () => {
      try {
        parser.close();
        if (failure) reject(failure);
        else resolve();
      } catch (e) {
        reject(e);
      }
    });
  });
}

/** The string attributes of a tag minus `skip`; undefined when none are left. */
function stringAttrs(
  attributes: Record<string, unknown>,
  skip: string[] = [],
): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(attributes)) {
    if (typeof v === "string" && !skip.includes(k)) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

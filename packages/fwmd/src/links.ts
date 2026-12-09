// Link destinations: the five forms (spec "The five forms"), resolved against an optional project.
import type { Finding, FwLink, LinkData, Project, ProjectObject } from "./model.ts";

/** Parses `a=b&c=d` (already percent-decoded by the caller where the spec says so). */
export function queryParams(q: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of q.split("&")) {
    const eq = part.indexOf("=");
    if (eq > 0) out.set(decodeSegment(part.slice(0, eq)), decodeSegment(part.slice(eq + 1)));
  }
  return out;
}

export const TOP_FOLDERS = [
  "lexicon",
  "texts",
  "grammar",
  "notebook",
  "lists",
  "reversals",
  "objects",
  "files",
];

const GUID = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;
export const isGuid = (s: string | undefined): boolean =>
  s !== undefined && new RegExp(`^${GUID.source}$`).test(s);

export interface LinkDest {
  form: "A" | "B" | "C" | "D" | "E" | "external";
  /** Root path with a homograph suffix etc., decoded segments joined by "/". */
  path?: string;
  guid?: string;
  /** For a motif alias path `objects/<guid>`: the GUID the path names. */
  aliasGuid?: string;
  tool?: string;
  tag?: string;
  database?: string;
  external?: string;
  project?: string;
}

/**
 * Reads the query of a stored `silfw://` URL; the `this$` database means this project and is dropped.
 * The whole query is percent-decoded and then each value again, as `classifyDestination` always did, so a
 * double-encoded value (`%2525`) reads as `%`.
 */
export function parseSilfwQuery(url: string): FwLink {
  const params = queryParams(decodeSegment(url.split("?")[1] ?? ""));
  const out: FwLink = {};
  const g = params.get("guid");
  if (g) out.guid = g;
  const t = params.get("tool");
  if (t) out.tool = t;
  const tag = params.get("tag");
  if (tag) out.tag = tag;
  const db = params.get("database");
  if (db && db !== "this$") out.database = db;
  return out;
}

export function decodeSegment(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Reads a destination into its form and parts. */
export function classifyDestination(dest: string, projectName?: string): LinkDest {
  if (/^silfw:\/\//i.test(dest)) {
    return { form: "C", ...parseSilfwQuery(dest) };
  }
  const motif = /^motif:\/\/projects\/([^/]+)\/([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(dest);
  if (motif) {
    const out: LinkDest = { form: "D", project: decodeSegment(motif[1] ?? "") };
    const rest = motif[2] ?? "";
    const g = queryParams(motif[3] ?? "").get("guid");
    if (g) out.guid = g;
    if (motif[4]) out.tag = motif[4];
    const alias = /^objects\/(.+)$/.exec(rest);
    if (alias && isGuid(alias[1])) out.aliasGuid = alias[1] as string;
    else out.path = `/${rest}`;
    void projectName;
    return out;
  }
  const alias = /^\/objects\/([^/#]+)(?:#(.*))?$/.exec(dest);
  if (alias && isGuid(alias[1])) {
    const out: LinkDest = { form: "E", guid: alias[1] as string };
    if (alias[2]) out.tag = alias[2];
    return out;
  }
  if (/^\.{1,2}\//.test(dest)) return { form: "B", path: dest };
  if (dest.startsWith("/")) {
    const top = dest.split("/")[1] ?? "";
    if (TOP_FOLDERS.includes(top)) {
      const hash = dest.indexOf("#");
      const out: LinkDest = { form: "A", path: hash >= 0 ? dest.slice(0, hash) : dest };
      if (hash >= 0) out.tag = dest.slice(hash + 1);
      return out;
    }
  }
  return { form: "external", external: dest };
}

/** Splits a path into decoded segments. */
export const pathSegments = (p: string): string[] =>
  p
    .split("/")
    .filter(Boolean)
    .map(decodeSegment)
    // A subscript homograph number is read as the number in parentheses.
    .map((seg) =>
      seg.replace(
        /([₀-₉]+)$/u,
        (d) => `(${d.replace(/[₀-₉]/gu, (c) => String(c.charCodeAt(0) - 0x2080))})`,
      ),
    );

/** Strips a trailing homograph or GUID-prefix suffix from a segment: palit(2), Epenthesis(77e41a02). */
export function stripSuffix(segment: string): {
  name: string;
  homograph?: number;
  prefix?: string;
} {
  const sub = /^(.*?)([₀-₉]+)$/u.exec(segment);
  if (sub) {
    const n = Number.parseInt(
      (sub[2] ?? "").replace(/[₀-₉]/gu, (d) => String(d.charCodeAt(0) - 0x2080)),
      10,
    );
    return { name: sub[1] ?? "", homograph: n };
  }
  const m = /^(.*)\(([0-9]{1,3}|[0-9a-f]{8})\)$/i.exec(segment);
  if (m) {
    const inner = m[2] ?? "";
    if (/^\d{1,3}$/.test(inner)) return { name: m[1] ?? "", homograph: Number.parseInt(inner, 10) };
    return { name: m[1] ?? "", prefix: inner.toLowerCase() };
  }
  return { name: segment };
}

const nfc = (s: string) => s.normalize("NFC");

/** Objects of a project that a path names: a path with no homograph number matches every homograph. */
export function findByPath(project: Project | undefined, path: string): ProjectObject[] {
  if (!project?.objects) return [];
  const want = pathSegments(path).map(nfc);
  const matches: ProjectObject[] = [];
  for (const o of project.objects) {
    if (!o.path || o.deleted) continue;
    const have = pathSegments(o.path).map(nfc);
    if (have.length !== want.length) continue;
    let exact = true;
    let loose = true;
    for (let i = 0; i < have.length; i++) {
      const h = have[i] ?? "";
      const w = want[i] ?? "";
      if (h !== w) exact = false;
      if (h !== w && stripSuffix(h).name !== w) loose = false;
    }
    if (exact || loose) matches.push(o);
  }
  const exacts = matches.filter(
    (o) =>
      pathSegments(o.path ?? "")
        .map(nfc)
        .join("/") === want.join("/"),
  );
  return exacts.length > 0 ? exacts : matches;
}

export function findByGuid(project: Project | undefined, guid: string): ProjectObject | undefined {
  return project?.objects?.find((o) => o.guid.toLowerCase() === guid.toLowerCase());
}

export type LinkFindingSink = (
  f: Omit<Finding, "range" | "severity" | "message"> & { message?: string },
) => void;

export function linkData(
  guid: string,
  tool: string | undefined,
  extra: Partial<LinkData> = {},
): LinkData {
  const out: LinkData = { guid, ...extra };
  if (tool) out.tool = tool;
  return out;
}

const SAFE_SCHEMES = new Set(["http", "https", "mailto", "silfw"]);

/** The address when it is safe to put in an `href` (http, https, mailto, silfw); otherwise undefined. */
export function safeHref(address: string): string | undefined {
  // Control characters and spaces before the scheme are ignored by browsers, so reject them outright.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to detect them
  if (/[\u0000- ]/.test(address.slice(0, 1))) return undefined;
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(address);
  return m && SAFE_SCHEMES.has((m[1] ?? "").toLowerCase()) ? address : undefined;
}

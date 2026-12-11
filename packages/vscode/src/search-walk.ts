/**
 * The search's walk over a folder (#217): one directory listing at a time, never the whole tree, honouring the
 * exclusions the person already set (`files.exclude`, `search.exclude`, `.gitignore`) and Vern's own never-read
 * folders. Vscode-free: the host gives it a `WalkFs`.
 */

export interface WalkEntry {
  name: string;
  dir: boolean;
}

export interface WalkFs {
  /** The entries of a directory; `dir` is a path relative to the walk's root, `/`-separated, "" for the root. */
  list(dir: string): Promise<WalkEntry[]>;
  /** A text file, or undefined when it is missing or unreadable. */
  text(path: string): Promise<string | undefined>;
}

export interface WalkOptions {
  /** Globs (VS Code's `files.exclude`/`search.exclude` keys), relative to the root. */
  excludeGlobs?: readonly string[];
  /** Folder names never entered, wherever they are. */
  skipDirs?: readonly string[];
  /** Read `.gitignore` files (the supported subset: see `parseGitignore`). */
  useIgnoreFiles?: boolean;
  /** Which files to yield, by relative path. */
  wanted?: (path: string) => boolean;
  signal?: AbortSignal;
}

/** A glob in VS Code's flavour (`**`, `*`, `?`, `{a,b}`, `[abc]`) as a whole-path regular expression. */
export function globToRegExp(glob: string): RegExp {
  let out = "";
  let braces = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob.charAt(i);
    if (c === "*") {
      if (glob[i + 1] === "*") {
        const slashAfter = glob[i + 2] === "/";
        const atStart = i === 0 || glob[i - 1] === "/";
        if (atStart && slashAfter) {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else if (c === "{") {
      out += "(?:";
      braces++;
    } else if (c === "}" && braces > 0) {
      out += ")";
      braces--;
    } else if (c === "," && braces > 0) out += "|";
    else if (c === "[") {
      const end = glob.indexOf("]", i + 1);
      if (end > i) {
        out += `[${glob
          .slice(i + 1, end)
          .replace(/^!/, "^")
          .replace(/\\/g, "\\\\")}]`;
        i = end;
      } else out += "\\[";
    } else out += c.replace(/[.+^$()|\\\]]/g, "\\$&");
  }
  return new RegExp(`^${out}$`);
}

interface IgnoreRule {
  re: RegExp;
  negate: boolean;
  dirOnly: boolean;
}

/**
 * A `.gitignore`'s rules, as far as Vern reads them: comments, negation (`!`), a trailing `/` (folders only), a
 * pattern with a `/` in it is anchored to the file's folder and one without matches at any depth. Escapes, global
 * and parent ignore files and `.git/info/exclude` are not read.
 */
export function parseGitignore(text: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.replace(/(?<!\\)\s+$/, "");
    if (line === "" || line.startsWith("#")) continue;
    const negate = line.startsWith("!");
    if (negate) line = line.slice(1);
    const dirOnly = line.endsWith("/");
    if (dirOnly) line = line.slice(0, -1);
    if (line === "") continue;
    const anchored = line.includes("/");
    line = line.replace(/^\//, "");
    rules.push({ re: globToRegExp(anchored ? line : `**/${line}`), negate, dirOnly });
  }
  return rules;
}

interface IgnoreScope {
  base: string;
  rules: IgnoreRule[];
}

const join = (dir: string, name: string) => (dir === "" ? name : `${dir}/${name}`);

function ignored(scopes: readonly IgnoreScope[], path: string, dir: boolean): boolean {
  let verdict = false;
  for (const s of scopes) {
    const rel = s.base === "" ? path : path.slice(s.base.length + 1);
    for (const r of s.rules) {
      if (r.dirOnly && !dir) continue;
      if (r.re.test(rel)) verdict = !r.negate;
    }
  }
  return verdict;
}

/**
 * The relative paths of the files under the root that `wanted` accepts, in a stable order (a folder's files
 * first, then its folders, each by name). Depth-first, so what is held is one directory's listing per level.
 */
export async function* walkFiles(fs: WalkFs, opts: WalkOptions = {}): AsyncGenerator<string> {
  const exclude = (opts.excludeGlobs ?? []).map(globToRegExp);
  const skip = new Set(opts.skipDirs ?? []);
  const wanted = opts.wanted ?? (() => true);
  interface Frame {
    dir: string;
    scopes: IgnoreScope[];
  }
  const stack: Frame[] = [{ dir: "", scopes: [] }];
  while (stack.length > 0) {
    if (opts.signal?.aborted) return;
    const frame = stack.pop() as Frame;
    let entries: WalkEntry[];
    try {
      entries = await fs.list(frame.dir);
    } catch {
      continue; // unreadable or gone: not a search failure
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    let scopes = frame.scopes;
    if (opts.useIgnoreFiles && entries.some((e) => !e.dir && e.name === ".gitignore")) {
      const text = await fs.text(join(frame.dir, ".gitignore"));
      if (text !== undefined)
        scopes = [...scopes, { base: frame.dir, rules: parseGitignore(text) }];
    }
    const dirs: string[] = [];
    for (const e of entries) {
      const path = join(frame.dir, e.name);
      if (e.dir) {
        if (skip.has(e.name) || exclude.some((re) => re.test(path))) continue;
        if (ignored(scopes, path, true)) continue;
        dirs.push(path);
        continue;
      }
      if (!wanted(path) || exclude.some((re) => re.test(path))) continue;
      if (ignored(scopes, path, false)) continue;
      yield path;
    }
    // Pushed in reverse so the first folder by name is walked first.
    for (const d of dirs.reverse()) stack.push({ dir: d, scopes });
  }
}

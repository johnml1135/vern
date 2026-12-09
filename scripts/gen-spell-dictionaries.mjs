// The pinned Hunspell dictionary list: packages/engine/src/spell/data/dictionaries.json.
//   node scripts/gen-spell-dictionaries.mjs --check            offline: every entry has a pinned version, sha256, licence (npm run check)
//   node scripts/gen-spell-dictionaries.mjs --update <tsv>      network: re-pin from npm (latest version), hashing index.aff/index.dic.
//                                                               <tsv> is the wooorm licence table (package, SPDX); the npm
//                                                               `license` field must agree with it.
// Dictionaries are never vendored: Vern downloads them on demand (licence shown first) from the pinned URL.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const file = new URL("../packages/engine/src/spell/data/dictionaries.json", import.meta.url);
const sha = (b) => createHash("sha256").update(b).digest("hex");

/** Shared with the engine's tests: the integrity rules of one list. Returns the problems found. */
export function problems(list) {
  const out = [];
  if (!Array.isArray(list.dictionaries) || list.dictionaries.length === 0)
    return ["no dictionaries"];
  const tags = new Set();
  for (const d of list.dictionaries) {
    const id = d.tag ?? "(no tag)";
    if (typeof d.tag !== "string" || !d.tag) out.push(`${id}: tag`);
    else if (tags.has(d.tag.toLowerCase())) out.push(`${id}: duplicate tag`);
    else tags.add(d.tag.toLowerCase());
    if (!/^dictionary-[a-z0-9-]+$/.test(d.package ?? "")) out.push(`${id}: package`);
    if (!/^\d+\.\d+\.\d+$/.test(d.version ?? "")) out.push(`${id}: version is not pinned`);
    if (!/^[0-9a-f]{64}$/.test(d.aff?.sha256 ?? "")) out.push(`${id}: aff sha256`);
    if (!/^[0-9a-f]{64}$/.test(d.dic?.sha256 ?? "")) out.push(`${id}: dic sha256`);
    if (!Number.isInteger(d.aff?.bytes) || !Number.isInteger(d.dic?.bytes))
      out.push(`${id}: bytes`);
    if (typeof d.licence !== "string" || !d.licence.trim()) out.push(`${id}: licence`);
  }
  return out;
}

const url = (d, name) => `https://cdn.jsdelivr.net/npm/${d.package}@${d.version}/index.${name}`;

if (process.argv.includes("--check")) {
  const bad = problems(JSON.parse(readFileSync(file, "utf8")));
  if (bad.length) {
    console.error(`spell dictionaries: ${bad.join("; ")}`);
    process.exit(1);
  }
} else if (process.argv.includes("--update")) {
  const tsv = process.argv[process.argv.indexOf("--update") + 1];
  if (!tsv) throw new Error("--update needs the licence table (tsv)");
  const rows = readFileSync(tsv, "utf8")
    .split("\n")
    .map((l) => /`(dictionary-[^`]+)`\]\(dictionaries\/([^)]+)\)\s+(.+?)\s*$/.exec(l))
    .filter(Boolean);
  const get = async (u) => {
    const r = await fetch(u);
    if (!r.ok) throw new Error(`${u}: ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  };
  const dictionaries = [];
  for (const [, pkg, tag, licence] of rows) {
    const meta = await (await fetch(`https://registry.npmjs.org/${pkg}/latest`)).json();
    if (meta.license?.replace(/[()]/g, "") !== licence.replace(/[()]/g, ""))
      throw new Error(`${pkg}: npm says ${meta.license}, table says ${licence}`);
    const d = { tag, package: pkg, version: meta.version, licence };
    const aff = await get(url(d, "aff"));
    const dic = await get(url(d, "dic"));
    dictionaries.push({
      ...d,
      aff: { bytes: aff.length, sha256: sha(aff) },
      dic: { bytes: dic.length, sha256: sha(dic) },
    });
    console.error(`${pkg}@${meta.version}`);
  }
  const list = {
    source: "https://github.com/wooorm/dictionaries",
    urlTemplate: "https://cdn.jsdelivr.net/npm/{package}@{version}/index.{ext}",
    dictionaries,
  };
  writeFileSync(file, `${JSON.stringify(list, null, 1)}\n`);
} else {
  throw new Error("use --check or --update <tsv>");
}

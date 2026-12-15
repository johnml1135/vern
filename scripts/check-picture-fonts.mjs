// Fails when text the pictures show needs a glyph no installed font has (#362): tofu boxes in a walkthrough picture.
//   node scripts/check-picture-fonts.mjs <fixture dir>      (the dir `integration-fixture.mjs` wrote; run it first)
// Reads every code point of the generated workspace and the sample project, asks fontconfig which installed fonts
// cover each one (Tamil also in bold, which highlighted hits use), and checks no corpus word starts with a Tamil
// dependent sign (drawn as a dotted circle, needing U+25CC). Run it in every job that takes pictures, after the fonts.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const fc = (...args) => execFileSync("fc-list", args, { encoding: "utf8" }).trim();
const fail = (msg) => {
  console.error(`check-picture-fonts: ${msg}`);
  process.exitCode = 1;
};

const dir = resolve(process.argv[2] ?? "");
if (!process.argv[2]) {
  console.error("usage: check-picture-fonts.mjs <fixture dir>");
  process.exit(2);
}

const files = [];
const walk = (d) => {
  for (const name of readdirSync(d)) {
    const p = join(d, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(txt|md|usfm|fwdata)$/.test(name)) files.push(p);
  }
};
walk(join(dir, "workspace"));
walk(join(dir, "sample"));

const seen = new Set([0x25cc]); // the dotted circle a renderer draws for a dependent sign alone
const bad = new Map();
for (const f of files) {
  const text = readFileSync(f, "utf8");
  for (const ch of text) if (ch.codePointAt(0) > 0x7f) seen.add(ch.codePointAt(0));
  if (/\/workspace\/(corpus|stories|wordlist)\//.test(f))
    for (const w of text.split(/\s+/)) if (/^[ா-்ௗ]/.test(w)) bad.set(w, (bad.get(w) ?? 0) + 1);
}
if (bad.size)
  fail(
    `${bad.size} corpus words start with a Tamil dependent sign (not words; fix the generator): ${[...bad.keys()].slice(0, 5).join(" ")}`,
  );

// Every Tamil font a renderer may fall back to must be Noto Sans Tamil (.github/picture-fonts.conf rejects the distro ones).
const families = new Set(
  fc(":lang=ta", "family")
    .split("\n")
    .map((l) => l.split(",")[0].trim()),
);
for (const f of families)
  if (f && !/^Noto Sans Tamil(?: Supplement)?$/.test(f) && process.env.VERN_REQUIRE_SCREENSHOTS)
    fail(`another Tamil family is installed and a renderer may pick it: ${f}`);

const hex = (cp) => cp.toString(16).toUpperCase();
const missing = [];
const missingBold = [];
for (const cp of [...seen].sort((a, b) => a - b)) {
  if (!fc(`:charset=${hex(cp)}`, "family")) missing.push(cp);
  else if (
    cp >= 0x0b80 &&
    cp <= 0x0bff &&
    !/bold/i.test(fc(`:lang=ta:charset=${hex(cp)}`, "style"))
  )
    missingBold.push(cp);
}
const show = (list) => list.map((c) => `U+${hex(c).padStart(4, "0")}`).join(" ");
if (missing.length) fail(`no installed font has ${show(missing)}`);
if (missingBold.length) fail(`no installed Tamil font has a bold glyph for ${show(missingBold)}`);
console.log(`${seen.size} code points checked in ${files.length} files`);
if (process.exitCode)
  console.error(`Tamil fonts installed:\n${fc(":lang=ta", "family", "style", "file")}`);

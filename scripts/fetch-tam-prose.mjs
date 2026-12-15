// Rebuilds packages/vscode/test/fixtures/tam-prose/ (#338): about 5,000 words of ordinary modern Tamil prose, plain text,
// for timing and quality checks (spell, stems, suggest) on real text instead of the generated fixture.
//   A. Two short narrative books of the Biblica Open Indian Tamil Contemporary Version (eBible `tamtcv`, CC BY-SA 4.0),
//      from the USFM zip (sha256 checked); markers, headings, verse numbers and footnotes removed, one verse a line.
//   B. Three Tamil Wikipedia articles (CC BY-SA 4.0), plain-text extracts up to the "see also" section; headings and
//      short list lines removed. Wikipedia changes, so the committed files are the fixture; a rebuild gives the then-current
//      text and prints each article's revision id next to the one in ATTRIBUTION.md.
// Usage: node scripts/fetch-tam-prose.mjs [--check]   (--check: rebuild into a temp folder and compare with the committed files)

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const USFM_URL = "https://ebible.org/Scriptures/tamtcv_usfm.zip";
const USFM_SHA256 = "71d70e98c00e52ecb85c0bc953fe1fccf49300daa3b4919ccafdc1db22010a4d";
const BOOKS = [
  ["09-RUTtamtcv.usfm", "ruth.txt"],
  ["33-JONtamtcv.usfm", "jonah.txt"],
];
const ARTICLES = [
  ["தஞ்சாவூர்", "wiki-thanjavur.txt"],
  ["திருவள்ளுவர்", "wiki-thiruvalluvar.txt"],
  ["தைப்பொங்கல்", "wiki-pongal.txt"],
];
const STOP = /^==\s*(இதனையும் காண்க|மேற்கோள்கள்|உசாத்துணை|வெளி இணைப்புகள்|ஆதாரங்கள்|குறிப்புகள்|நூற்பட்டியல்)/u;
const UA = "vern-fixture-fetch/1.0 (https://github.com/johnml1135/vern)";
const words = (s) => (s.match(/[஀-௿]+/gu) ?? []).length;

export function usfmToText(usfm) {
  const out = [];
  for (const raw of usfm.split(/\r?\n/)) {
    const m = /^\\(v|p|q\d?|li\d?|pm|pmo|nb|b)\b\s*(.*)$/u.exec(raw);
    if (!m) continue;
    let t = m[2];
    if (m[1] === "v") t = t.replace(/^\d+(-\d+)?\s*/u, "");
    t = t
      .replace(/\\f\s.*?\\f\*/gu, "")
      .replace(/\\x\s.*?\\x\*/gu, "")
      .replace(/\\[a-z0-9+]+\*?\s?/gu, "")
      .replace(/\s+/gu, " ")
      .trim();
    if (words(t)) out.push(t);
  }
  return `${out.join("\n")}\n`;
}

export function extractToText(extract) {
  const out = [];
  for (const line of extract.split("\n")) {
    if (STOP.test(line)) break;
    if (line.startsWith("=")) continue;
    const t = line.normalize("NFC").replace(/\s+/gu, " ").trim();
    if (words(t) >= 8) out.push(t);
  }
  return `${out.join("\n")}\n`;
}

export async function build(dir) {
  mkdirSync(dir, { recursive: true });
  const zipBytes = Buffer.from(
    await (await fetch(USFM_URL, { headers: { "User-Agent": UA } })).arrayBuffer(),
  );
  const sha = createHash("sha256").update(zipBytes).digest("hex");
  if (sha !== USFM_SHA256) throw new Error(`${USFM_URL}: sha256 ${sha}, expected ${USFM_SHA256}`);
  const tmp = mkdtempSync(join(tmpdir(), "vern-tamtcv-"));
  writeFileSync(join(tmp, "tamtcv.zip"), zipBytes);
  const report = [];
  for (const [member, file] of BOOKS) {
    const usfm = execFileSync("unzip", ["-p", join(tmp, "tamtcv.zip"), member], {
      encoding: "utf8",
      maxBuffer: 1 << 26,
    });
    writeFileSync(join(dir, file), usfmToText(usfm));
    report.push(`${file}: from ${member}`);
  }
  for (const [title, file] of ARTICLES) {
    const q = new URLSearchParams({
      action: "query",
      prop: "extracts|revisions",
      explaintext: "1",
      rvprop: "ids",
      redirects: "1",
      titles: title,
      format: "json",
      formatversion: "2",
    });
    const j = await (
      await fetch(`https://ta.wikipedia.org/w/api.php?${q}`, { headers: { "User-Agent": UA } })
    ).json();
    const p = j.query.pages[0];
    writeFileSync(join(dir, file), extractToText(p.extract));
    report.push(`${file}: ${p.title}, revision ${p.revisions[0].revid}`);
  }
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const here = join(
    import.meta.dirname,
    "..",
    "packages",
    "vscode",
    "test",
    "fixtures",
    "tam-prose",
  );
  const check = process.argv.includes("--check");
  const dir = check ? mkdtempSync(join(tmpdir(), "vern-tam-prose-")) : here;
  const report = await build(dir);
  console.log(report.join("\n"));
  if (check) {
    for (const [, f] of [...BOOKS, ...ARTICLES]) {
      const same = readFileSync(join(dir, f), "utf8") === readFileSync(join(here, f), "utf8");
      console.log(
        `${f}: ${same ? "same as committed" : "DIFFERS from committed (Wikipedia moves on)"}`,
      );
    }
  }
}

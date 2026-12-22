// Runs the integration suite (#218): the pinned PanGloss and the public tam sample grammar on a generated
// real-sized workspace (thousands of files, tens of thousands of words, a 56,000-line word list), in a VS Code
// extension host. Locally only under xvfb (never DISPLAY=:0); CI runs it under `xvfb-run -a`.
//   node scripts/fetch-pangloss.mjs linux-x64 && xvfb-run -a npm run test:integration
// The workspace is made fresh under $VERN_INTEGRATION_DIR (default: a temp dir); the sample zip is cached in
// $VERN_SAMPLE_CACHE (default ~/.cache/vern-sample) and always sha256-checked against the pin.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fetchFwmd } from "./fetch-fwmd.mjs";
import { defaultCache, prepareFixture } from "./integration-fixture.mjs";
import { pictureFontsEnv } from "./picture-fonts.mjs";
import { startRunTmp } from "./test-tmp.mjs";

if (!process.env.DISPLAY) {
  console.error("DISPLAY is not set: run this under xvfb-run (never on a real desktop).");
  process.exit(2);
}
const root = resolve(import.meta.dirname, "..");
const key = `${process.platform}-${process.arch}`;
const bin =
  process.env.PANGLOSS_BIN ??
  join(
    root,
    "packages/vscode/dist/bin",
    `pangloss-${key}${process.platform === "win32" ? ".exe" : ""}`,
  );
if (!existsSync(bin)) {
  console.error(`no PanGloss at ${bin}: run \`node scripts/fetch-pangloss.mjs ${key}\` first.`);
  process.exit(2);
}
// The fixture and every test folder go in one run folder, removed at the end (#484).
const run = startRunTmp();
const out = process.env.VERN_INTEGRATION_DIR ?? mkdtempSync(join(tmpdir(), "vern-integration-"));
const started = Date.now();
const m = await prepareFixture(resolve(out), defaultCache());
console.log(
  `fixture: ${m.corpusFiles} files, ${m.corpusTokens} tokens, word list ${m.wordList.lines} lines (${m.wordList.distinct} distinct), sample ${m.sample.tag} (zip from ${m.sample.zipFrom}) in ${((Date.now() - started) / 1000).toFixed(1)} s`,
);
const fwmd = await fetchFwmd();
// The FWMD window's debugging port: its suite types and right-clicks in the Rich editor's webview (#569).
process.env.VERN_INTEGRATION_CDP_PORT ||= "9339";
// Boxes in a picture are a font-set problem (#362): stop before the run when its text needs a glyph no font has.
const fontEnv = pictureFontsEnv(Boolean(process.env.VERN_REQUIRE_SCREENSHOTS));
const fonts = spawnSync("node", [join(root, "scripts/check-picture-fonts.mjs"), resolve(out)], {
  stdio: "inherit",
  env: { ...process.env, ...fontEnv },
});
if (process.env.VERN_REQUIRE_SCREENSHOTS && fonts.status !== 0) {
  run.finish();
  process.exit(fonts.status ?? 1);
}
// The FWMD suite writes this file when its test passes, so a run that left it out cannot pass.
const fwmdRan = join(resolve(out), "fwmd-suite-ran");
rmSync(fwmdRan, { force: true });
const r = spawnSync("npm", ["run", "test:integration", "-w", "vern"], {
  cwd: root,
  stdio: "inherit",
  env: {
    ...process.env,
    ...fontEnv,
    PANGLOSS_BIN: bin,
    VERN_INTEGRATION_WORKSPACE: m.workspace,
    VERN_INTEGRATION_FWMD: fwmd,
    VERN_INTEGRATION_FWMD_RAN: fwmdRan,
    VERN_INTEGRATION_MANIFEST: join(resolve(out), "manifest.json"),
    VERN_REQUIRE_SCREENSHOTS: process.env.VERN_REQUIRE_SCREENSHOTS ?? "",
  },
});
// A local VERN_INTEGRATION_GREP run of one other test leaves the suite out on purpose.
let status = r.status ?? 1;
if (status === 0 && !process.env.VERN_INTEGRATION_GREP && !existsSync(fwmdRan)) {
  console.error("the FieldWorks Markdown suite did not run (no fwmd-*.test.cjs result).");
  status = 1;
}
run.finish();
process.exit(status);

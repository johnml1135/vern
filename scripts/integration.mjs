// Runs the integration suite (#218): the pinned PanGloss and the public tam sample grammar on a generated
// real-sized workspace (thousands of files, tens of thousands of words, a 56,000-line word list), in a VS Code
// extension host. Locally only under xvfb (never DISPLAY=:0); CI runs it under `xvfb-run -a`.
//   node scripts/fetch-pangloss.mjs linux-x64, then
//   d=$(mktemp -d -p /dev/shm); VERN_XVFB_FBDIR=$d xvfb-run -a -s "-screen 0 1440x900x24 -nocursor -fbdir $d" npm run test:integration; rm -r $d
// (without the two -fbdir settings there are no pictures).
// The workspace is made fresh under $VERN_INTEGRATION_DIR (default: a temp dir); the sample zip is cached in
// $VERN_SAMPLE_CACHE (default ~/.cache/vern-sample) and always sha256-checked against the pin.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fetchFwmd } from "./fetch-fwmd.mjs";
import { defaultCache, prepareFixture } from "./integration-fixture.mjs";
import { PARTS } from "./integration-parts.mjs";
import { pictureFontsEnv } from "./picture-fonts.mjs";
import { startRunTmp } from "./test-tmp.mjs";

if (!process.env.DISPLAY) {
  console.error("DISPLAY is not set: run this under xvfb-run (never on a real desktop).");
  process.exit(2);
}
const part = process.env.VERN_INTEGRATION_PART;
if (part && !Object.hasOwn(PARTS, part)) {
  console.error(`VERN_INTEGRATION_PART is ${part}: it is one of ${Object.keys(PARTS).join(", ")}.`);
  process.exit(2);
}
const labels = part ? PARTS[part] : [];
// The `main` part has no FieldWorks Markdown window, so it neither builds it nor asks for its markers.
const withFwmd = part !== "main";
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
const fwmd = withFwmd ? await fetchFwmd() : "";
// The FWMD window's debugging port: its suite types and right-clicks in the Rich editor's webview (#569).
// A free port, so two local runs do not drive each other's window.
process.env.VERN_INTEGRATION_CDP_PORT ||= String(
  await new Promise((done) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  }),
);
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
// Each FWMD suite writes its file when its last test passes, so a run that left one out cannot pass.
const fwmdRan = join(resolve(out), "fwmd-suite-ran");
const fwmdLiveRan = join(resolve(out), "fwmd-live-suite-ran");
const fwmdLangRan = join(resolve(out), "fwmd-lang-suite-ran");
for (const f of [fwmdRan, fwmdLiveRan, fwmdLangRan]) rmSync(f, { force: true });
const r = spawnSync(
  "npm",
  ["run", "test:integration", "-w", "vern", "--", ...labels.flatMap((l) => ["--label", l])],
  {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      ...fontEnv,
      PANGLOSS_BIN: bin,
      VERN_INTEGRATION_WORKSPACE: m.workspace,
      VERN_INTEGRATION_FWMD: fwmd,
      VERN_INTEGRATION_FWMD_RAN: fwmdRan,
      VERN_INTEGRATION_FWMD_LIVE_RAN: fwmdLiveRan,
      VERN_INTEGRATION_FWMD_LANG_RAN: fwmdLangRan,
      VERN_INTEGRATION_MANIFEST: join(resolve(out), "manifest.json"),
      VERN_REQUIRE_SCREENSHOTS: process.env.VERN_REQUIRE_SCREENSHOTS ?? "",
    },
  },
);
// A local VERN_INTEGRATION_GREP run of one other test leaves the suite out on purpose.
let status = r.status ?? 1;
if (
  status === 0 &&
  withFwmd &&
  !process.env.VERN_INTEGRATION_GREP &&
  ![fwmdRan, fwmdLiveRan, fwmdLangRan].every((f) => existsSync(f))
) {
  console.error("the FieldWorks Markdown suite did not run (no fwmd-*.test.cjs result).");
  status = 1;
}
run.finish();
process.exit(status);

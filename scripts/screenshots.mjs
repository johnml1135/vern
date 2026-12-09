// Renders vern's real UI for the README and writes PNGs. CI-only in practice: it needs xvfb, ImageMagick `import`
// and the pinned PanGloss, and the repo's rule is that no GUI opens on a developer machine without them.
// The data is the MIT conformance witness copy and nothing else (never a private project).
//   node scripts/screenshots.mjs <witness fieldworks dir> <out dir>
// Run under xvfb: `xvfb-run -a -s "-screen 0 1440x900x24" node scripts/screenshots.mjs ...` after
// `npm run build` and `node scripts/fetch-pangloss.mjs linux-x64`.
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { prepareWitnessCopy } from "./witness-copy.mjs";

const [witnessDir, outDir] = process.argv.slice(2);
if (!witnessDir || !outDir) {
  console.error("usage: screenshots.mjs <witness fieldworks dir> <out dir>");
  process.exit(2);
}
if (!process.env.DISPLAY) {
  console.error("DISPLAY is not set: run this under xvfb-run (never on a real desktop).");
  process.exit(2);
}
const root = resolve(import.meta.dirname, "..");
const env = {
  ...process.env,
  PANGLOSS_BIN: join(root, "packages/vscode/dist/bin/pangloss-linux-x64"),
  VERN_TEST_FWDATA: prepareWitnessCopy(
    witnessDir,
    mkdtempSync(join(tmpdir(), "vern-shot-witness-")),
  ),
  VERN_SCREENSHOT_DIR: resolve(outDir),
};
const r = spawnSync("npm", ["run", "test", "-w", "vern", "--", "--grep", "README screenshots"], {
  cwd: root,
  env,
  stdio: "inherit",
});
process.exit(r.status ?? 1);

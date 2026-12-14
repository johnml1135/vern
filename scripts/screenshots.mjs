// Recollects the README pictures: `npm run screenshots` overwrites docs/images/ (the list is scripts/readme-shots.json).
// One pipeline: the integration suite's `takeScreenshot` on the public tam sample (vern-sample.pin.json) and the
// pinned PanGloss, in a real VS Code window under a virtual display, then each picture is cropped and reduced to 128 colours.
//   node scripts/fetch-pangloss.mjs linux-x64
//   xvfb-run -a -s "-screen 0 1440x900x24" npm run screenshots
// Never on DISPLAY=:0. Needs ImageMagick and a complete Tamil font (fonts-noto-core), or the pictures show boxes.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { defaultCache, prepareFixture } from "./integration-fixture.mjs";

const root = resolve(import.meta.dirname, "..");
const { dir, shots } = JSON.parse(readFileSync(join(root, "scripts/readme-shots.json"), "utf8"));
const outDir = resolve(root, process.env.VERN_README_SHOTS_DIR ?? dir);

// The same refusal as takeScreenshot, before the fixture download and the VS Code start.
const display = process.env.DISPLAY ?? "";
if (display === "" || /^:[01](\.\d+)?$/.test(display) || process.env.WAYLAND_DISPLAY) {
  console.error(
    `no screenshots on DISPLAY=${display}: run this under xvfb-run (never on a real desktop).`,
  );
  process.exit(2);
}
const key = `${process.platform}-${process.arch}`;
const bin = process.env.PANGLOSS_BIN ?? join(root, "packages/vscode/dist/bin", `pangloss-${key}`);
if (!existsSync(bin)) {
  console.error(`no PanGloss at ${bin}: run \`node scripts/fetch-pangloss.mjs ${key}\` first.`);
  process.exit(2);
}
const magick = ["magick", "convert"].find((c) => spawnSync(c, ["-version"]).status === 0);
if (!magick) {
  console.error("ImageMagick is not installed (magick or convert).");
  process.exit(2);
}

const work = mkdtempSync(join(tmpdir(), "vern-readme-shots-"));
const raw = join(work, "raw");
try {
  const m = await prepareFixture(join(work, "fixture"), defaultCache());
  const r = spawnSync(
    "npm",
    ["run", "test:integration", "-w", "vern", "--", "--grep", "README screenshots"],
    {
      cwd: root,
      stdio: "inherit",
      env: {
        ...process.env,
        PANGLOSS_BIN: bin,
        VERN_INTEGRATION_WORKSPACE: m.workspace,
        VERN_INTEGRATION_MANIFEST: join(work, "fixture", "manifest.json"),
        VERN_README_SHOTS_DIR: raw,
        VERN_REQUIRE_SCREENSHOTS: "1",
      },
    },
  );
  if (r.status !== 0) process.exit(r.status ?? 1);
  const got = readdirSync(raw).filter((f) => f.endsWith(".png"));
  const want = shots.map((s) => `${s.name}.png`);
  const missing = want.filter((f) => !got.includes(f));
  if (missing.length > 0 || got.length !== want.length) {
    console.error(`pictures wanted ${want.join(", ")}; got ${got.join(", ")}`);
    process.exit(1);
  }
  // Crop to the part of the window that shows the feature (geometry per picture in readme-shots.json).
  for (const { name, crop } of shots) {
    const f = `${name}.png`;
    const args = [
      join(raw, f),
      "-crop",
      crop,
      "+repage",
      "-colors",
      "128",
      "-strip",
      join(outDir, f),
    ];
    const c = spawnSync(magick, args, { stdio: "inherit" });
    if (c.status !== 0) process.exit(c.status ?? 1);
  }
  console.log(`wrote ${want.length} pictures to ${outDir}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}

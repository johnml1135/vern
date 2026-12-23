// Recollects the README pictures: `npm run screenshots` overwrites docs/images/ (the list is scripts/readme-shots.json).
// One pipeline: the integration suite's `takeScreenshot` on the public tam sample (vern-sample.pin.json) and the
// pinned PanGloss, in a real VS Code window under a virtual display, then each picture is cropped and written as lossless truecolor.
//   node scripts/fetch-pangloss.mjs linux-x64
//   d=$(mktemp -d -p /dev/shm); VERN_XVFB_FBDIR=$d xvfb-run -a -s "-screen 0 1440x900x24 -nocursor -fbdir $d" npm run screenshots; rm -r $d
// Never on DISPLAY=:0. Needs ImageMagick and the pinned Tamil fonts (scripts/install-picture-fonts.sh), or the pictures show boxes.
// The CANONICAL renderer is the readme-screenshots workflow (ubuntu-latest, the pinned fonts): commit its pictures.
// A local run is a preview: other fonts or Chrome builds move pixels.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { defaultCache, prepareFixture } from "./integration-fixture.mjs";
import { pictureFontsEnv } from "./picture-fonts.mjs";
import { changeLimit, maskArgs } from "./readme-compare.mjs";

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

// Pixels (after the 2% colour fuzz) that may differ before a picture counts as changed: the smaller of a share of the
// picture and an absolute count, so one missing squiggle fails (scripts/readme-compare.mjs, #300). Known noisy zones are
// masked per picture (`mask` in readme-shots.json) instead of widening the limit.
const work = mkdtempSync(join(tmpdir(), "vern-readme-shots-"));
const raw = join(work, "raw");
const fontEnv = pictureFontsEnv(true);
try {
  const m = await prepareFixture(join(work, "fixture"), defaultCache());
  // Boxes in a picture are a font-set problem (#362): stop when its text needs a glyph no installed font has.
  const fonts = spawnSync(
    "node",
    [join(root, "scripts/check-picture-fonts.mjs"), join(work, "fixture")],
    {
      stdio: "inherit",
      env: { ...process.env, ...fontEnv, VERN_REQUIRE_SCREENSHOTS: "1" },
    },
  );
  if (fonts.status !== 0) throw new Error("the font set cannot draw the picture text (see above)");
  const r = spawnSync(
    "npm",
    ["run", "test:integration", "-w", "vern", "--", "--grep", "README screenshots"],
    {
      cwd: root,
      stdio: "inherit",
      env: {
        ...process.env,
        ...fontEnv,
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
  // Crop to the part of the window that shows the feature (geometry per picture in readme-shots.json). The PNG is
  // lossless truecolor: a palette with dither speckles the flat backgrounds. A new picture that differs from the
  // committed one by at most NOISE of its pixels (fuzz 2%: antialiasing, a cursor) is not written, so an unchanged
  // UI gives an unchanged checkout and the workflow pushes nothing.
  const tool = (name, args, opts) =>
    magick === "magick" ? spawnSync("magick", [name, ...args], opts) : spawnSync(name, args, opts);
  let kept = 0;
  for (const { name, crop, mask = [] } of shots) {
    const f = `${name}.png`;
    const fresh = join(work, `fresh-${f}`);
    const c = tool(
      "convert",
      [
        join(raw, f),
        "-crop",
        crop,
        "+repage",
        "-strip",
        "-define",
        "png:color-type=2",
        "-define",
        "png:compression-level=9",
        fresh,
      ],
      { stdio: "inherit" },
    );
    if (c.status !== 0) process.exit(c.status ?? 1);
    const old = join(outDir, f);
    if (existsSync(old)) {
      // Compare copies with the noisy zones painted black. compare prints the number of differing pixels on stderr;
      // a different size is an error and counts as changed.
      const paint = maskArgs(mask);
      const a = join(work, `a-${f}`);
      const b = join(work, `b-${f}`);
      tool("convert", [old, ...paint, a]);
      tool("convert", [fresh, ...paint, b]);
      const d = tool("compare", ["-metric", "AE", "-fuzz", "2%", a, b, "null:"], {
        encoding: "utf8",
      });
      const [w, h] = crop.split("+")[0].split("x").map(Number);
      const differing = Number.parseInt(d.stderr ?? "", 10);
      const limit = changeLimit(w, h);
      console.log(`AE ${name}: ${Number.isFinite(differing) ? differing : "unreadable"}/${limit}`);
      if (Number.isFinite(differing) && differing <= limit) {
        kept++;
        continue;
      }
    }
    copyFileSync(fresh, old);
    console.log(`changed: ${f}`);
  }
  console.log(`${want.length} pictures in ${outDir}, ${kept} unchanged within the noise threshold`);
} finally {
  rmSync(work, { recursive: true, force: true });
}

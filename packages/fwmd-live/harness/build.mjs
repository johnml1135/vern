// Builds the browser harness: the real webview bundle (packages/vscode/dist/fwmd-editor, built by
// `vite build --config vite.fwmd.config.ts`) beside the simulated host. Output: packages/fwmd-live/dist/harness.
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "dist", "harness");
const bundle = join(here, "..", "..", "vscode", "dist", "fwmd-editor");
if (!existsSync(join(bundle, "fwmd-editor.js")))
  throw new Error(
    "build the webview first: npm run build -w vern (or vite build --config vite.fwmd.config.ts)",
  );
mkdirSync(out, { recursive: true });
await build({
  entryPoints: [join(here, "host-sim.ts")],
  outfile: join(out, "host-sim.js"),
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  loader: { ".css": "empty" },
  conditions: ["browser"],
  define: { "process.env.NODE_ENV": '"production"' },
  jsx: "automatic",
});
for (const f of ["index.html", "theme.css"]) cpSync(join(here, f), join(out, f));
cpSync(bundle, out, { recursive: true });
// The machine has no Tamil or Arabic font; the OFL Noto/Scheherazade files are fetched by hand into the cache.
const fonts = join(homedir(), ".cache", "fwmd-harness-fonts");
let css = "";
for (const [family, pkg, file] of [
  ["Noto Sans Tamil", "fontsource-noto-sans-tamil", "noto-sans-tamil-tamil-400-normal.woff2"],
  ["Scheherazade New", "fontsource-scheherazade-new", "scheherazade-new-arabic-400-normal.woff2"],
]) {
  const dir = existsSync(fonts)
    ? readdirSync(fonts).find((d) => d.startsWith(`${pkg}-`) && !d.endsWith(".tgz"))
    : undefined;
  const found = dir ? join(fonts, dir, "package", "files", file) : undefined;
  if (found && existsSync(found)) {
    cpSync(found, join(out, file));
    css += `@font-face { font-family: "${family}"; src: url("${file}") format("woff2"); }\n`;
  }
}
writeFileSync(join(out, "fonts.css"), css);
console.log("harness built in", out);

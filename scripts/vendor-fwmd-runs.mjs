// Builds FieldWorks Markdown's parser (`markdown-it-fwmd/runs`) at the commit in fwmd.pin.json into
// packages/extract/vendor/markdown-it-fwmd/, which is committed (#563). So `npm ci` and the `check` job need no network
// and no FWMD build. Run it after moving the pin: `node scripts/vendor-fwmd-runs.mjs`. markdown-it stays external: vern
// installs it itself and the block scan uses it too. The extension's API types come from the same commit.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { checkPin } from "./fetch-fwmd.mjs";

const root = resolve(import.meta.dirname, "..");
const out = join(root, "packages/extract/vendor/markdown-it-fwmd");
const pin = checkPin(JSON.parse(readFileSync(join(root, "fwmd.pin.json"), "utf8")));

const env = () =>
  Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k)));
function run(command, args, cwd) {
  const r = spawnSync(command, args, {
    cwd,
    env: env(),
    stdio: "inherit",
    shell: process.platform === "win32" && (command === "npm" || command === "npx"),
  });
  if (r.status !== 0) throw new Error(`${command} ${args.join(" ")} failed (${r.status})`);
}
const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

const tmp = mkdtempSync(join(tmpdir(), "vern-fwmd-runs-"));
try {
  run("git", ["init", "-q"], tmp);
  run("git", ["fetch", "-q", "--depth", "1", `https://github.com/${pin.repo}`, pin.commit], tmp);
  run("git", ["checkout", "-q", "--detach", "FETCH_HEAD"], tmp);
  const pkg = join(tmp, "packages/markdown-it-fwmd");
  run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--workspaces=false"], pkg);

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  await build({
    absWorkingDir: pkg,
    stdin: {
      contents: [
        'export * from "./src/runs.ts";',
        'export { fwmdSyntax } from "./src/plugin.ts";',
        'export { matchWritingSystem } from "./src/ws.ts";',
        "",
      ].join("\n"),
      resolveDir: pkg,
      loader: "ts",
    },
    outfile: join(out, "runs.js"),
    bundle: true,
    format: "esm",
    platform: "neutral",
    mainFields: ["module", "main"],
    target: "es2022",
    external: ["markdown-it"],
    charset: "utf8",
    banner: {
      js: `// markdown-it-fwmd/runs (+ fwmdSyntax, matchWritingSystem) of ${pin.repo} at ${pin.commit}. MIT; see LICENSE.\n// Built by scripts/vendor-fwmd-runs.mjs. Do not edit.`,
    },
  });

  // The types: the compiler's own declarations for what runs.d.ts reaches, plus the two re-exports added above.
  const types = join(tmp, "types");
  run("npx", ["tsc", "-p", "tsconfig.esm.json", "--emitDeclarationOnly", "--outDir", types], pkg);
  for (const name of ["runs", "check", "cut", "positions", "ws", "yaml"])
    copyFileSync(join(types, `${name}.d.ts`), join(out, `${name}.d.ts`));
  writeFileSync(
    join(out, "runs.d.ts"),
    `${readFileSync(join(out, "runs.d.ts"), "utf8").trimEnd()}\nexport { matchWritingSystem, type WsMatch, type WsMatchReason } from './ws.js';\nimport type MarkdownIt from 'markdown-it';\nexport declare function fwmdSyntax(md: MarkdownIt): void;\n`,
  );

  // The extension's API types, which FWMD publishes as `@fwmd/editor/vscode-api` from its next release. Both files hold
  // types only, so each is a declaration file as it stands.
  for (const name of ["vscode-api", "shared-types"])
    copyFileSync(join(tmp, "packages/editor/src", `${name}.cts`), join(out, `${name}.d.cts`));

  copyFileSync(join(pkg, "LICENSE"), join(out, "LICENSE"));
  const spans = join(pkg, "node_modules/markdown-it-bracketed-spans");
  const spansVersion = JSON.parse(readFileSync(join(spans, "package.json"), "utf8")).version;
  const spansLicense = readdirSync(spans).find((f) => /^licen[cs]e/i.test(f));
  if (!spansLicense) throw new Error("markdown-it-bracketed-spans has no licence file");
  writeFileSync(
    join(out, "THIRD-PARTY-LICENSES.md"),
    `${readFileSync(join(pkg, "THIRD-PARTY-LICENSES.md"), "utf8")}\n## markdown-it-bracketed-spans ${spansVersion} (inside runs.js)\n\n\`\`\`text\n${readFileSync(join(spans, spansLicense), "utf8").trim()}\n\`\`\`\n`,
  );

  // FWMD's own expected results, run by vern's tests against the vendored module.
  const fixtures = join(tmp, "fixtures");
  copyFileSync(join(fixtures, "cut-points.json"), join(out, "cut-points.json"));
  const cases = {};
  for (const name of readdirSync(fixtures).sort()) {
    const input = join(fixtures, name, "input.md");
    const expected = join(fixtures, name, "expected-runs.json");
    if (!existsSync(input) || !existsSync(expected)) continue;
    cases[name] = {
      input: readFileSync(input, "utf8"),
      runs: JSON.parse(readFileSync(expected, "utf8")),
    };
  }
  writeFileSync(join(out, "expected-runs.json"), `${JSON.stringify(cases)}\n`);

  const files = Object.fromEntries(
    readdirSync(out)
      .sort()
      .map((f) => [f, sha256(join(out, f))]),
  );
  writeFileSync(
    join(out, "PROVENANCE.json"),
    `${JSON.stringify({ source: `https://github.com/${pin.repo}`, commit: pin.commit, sha256: files }, null, 2)}\n`,
  );
  console.log(`vendored ${Object.keys(cases).length} fixtures and runs.js of ${pin.commit}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

import * as assert from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as vscode from "vscode";

// dist/test/x.cjs and dist/test-integration/x.cjs -> repo root
const repoRoot = resolve(__dirname, "../../../..");

export type Theme = "light" | "dark";
const THEME_NAME: Record<Theme, string> = {
  light: "Default Light Modern",
  dark: "Default Dark Modern",
};

export interface ScreenshotOptions {
  /** `light` or `dark` shoots once in that theme; `both` shoots `<name>.light.png` and `<name>.dark.png`. Default: the theme as it is. */
  theme?: Theme | "both";
  /** Where the PNGs go. Default: `$VERN_SCREENS_DIR`, else `<repo>/test-results/screens` (the CI artifact). */
  dir?: string;
  /** Wait before the shot so a hover, a squiggle or a panel has drawn. Default 1500 ms. */
  settleMs?: number;
  /** Leave notification toasts on screen: for a picture of a warning. Default: cleared before the shot. */
  keepNotifications?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Takes a picture of the VS Code window the test host runs in and returns the files written. It is the one helper
 * for walkthrough and README pictures (docs/walkthroughs/README.md). It shoots the whole X screen with ImageMagick
 * `import`, so it only works under a virtual display: it refuses `DISPLAY=:0`/`:1` and a set `WAYLAND_DISPLAY` (on WSL that is the owner's desktop).
 * Without ImageMagick it returns [] and says so, unless `VERN_REQUIRE_SCREENSHOTS` is set (CI sets it).
 */
export async function takeScreenshot(
  name: string,
  options: ScreenshotOptions = {},
): Promise<string[]> {
  assert.match(name, /^[\w.-]+$/, `a screenshot name is letters, digits, dot, dash: ${name}`);
  const display = process.env.DISPLAY ?? "";
  // WSLg's display is :0, :0.0 or (rarely) :1 with a Wayland socket: refuse all of them, only xvfb is allowed.
  assert.ok(
    display !== "" && !/^:[01](\.\d+)?$/.test(display) && !process.env.WAYLAND_DISPLAY,
    `no screenshots on DISPLAY=${display}${process.env.WAYLAND_DISPLAY ? " with WAYLAND_DISPLAY set" : ""}: use xvfb`,
  );
  const probe = spawnSync("import", ["-version"], { stdio: "ignore" });
  if (probe.error) {
    if (process.env.VERN_REQUIRE_SCREENSHOTS) throw new Error("ImageMagick `import` is missing");
    console.log(`takeScreenshot(${name}): ImageMagick \`import\` is not installed, no picture`);
    return [];
  }
  const dir = options.dir ?? process.env.VERN_SCREENS_DIR ?? join(repoRoot, "test-results/screens");
  mkdirSync(dir, { recursive: true });
  const cfg = vscode.workspace.getConfiguration();
  const settle = options.settleMs ?? 1500;
  const shoot = async (file: string) => {
    // Settle first, then clear: a toast that appeared while the view drew ("preparing PanGloss") must not be in the picture.
    await sleep(settle);
    if (!options.keepNotifications) {
      await vscode.commands.executeCommand("notifications.clearAll");
      await vscode.commands.executeCommand("notifications.hideToasts");
    }
    await sleep(400);
    // TEMP #391 dump
    writeFileSync(
      file.replace(/\.png$/, ".problems.json"),
      JSON.stringify(
        vscode.languages.getDiagnostics().flatMap(([u, ds]) =>
          ds.map((d) => [vscode.workspace.asRelativePath(u), d.source, String(d.code), d.severity, d.range.start.line, d.message.slice(0, 80)]),
        ),
        null,
        0,
      ).replace(/\],\[/g, "],\n["),
    );
    const r = spawnSync("import", ["-window", "root", file]);
    if (r.status !== 0) throw new Error(`import failed for ${file}: ${r.stderr?.toString()}`);
    return file;
  };
  const theme = options.theme;
  if (theme === undefined) return [await shoot(join(dir, `${name}.png`))];
  const before = cfg.get<string>("workbench.colorTheme");
  const themes: Theme[] = theme === "both" ? ["light", "dark"] : [theme];
  const written: string[] = [];
  try {
    for (const t of themes) {
      await cfg.update("workbench.colorTheme", THEME_NAME[t], vscode.ConfigurationTarget.Global);
      // The theme change repaints the window; give it a moment before the settle wait inside `shoot`.
      await sleep(800);
      written.push(await shoot(join(dir, theme === "both" ? `${name}.${t}.png` : `${name}.png`)));
    }
  } finally {
    await cfg.update("workbench.colorTheme", before, vscode.ConfigurationTarget.Global);
  }
  return written;
}

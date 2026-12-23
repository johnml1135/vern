import * as assert from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as vscode from "vscode";
import { encodePng, readXwd } from "./framebuffer";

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
  /** The longest wait before the shot for a hover, a squiggle or a panel to draw. Default 1500 ms. */
  settleMs?: number;
  /**
   * The shortest wait, for what can leave the window still before it is drawn (a hover being asked for).
   * Default: `THEME_MS`, or `settleMs` if less.
   */
  drawMs?: number;
  /** Leave notification toasts on screen: for a picture of a warning. Default: cleared before the shot. */
  keepNotifications?: boolean;
}

/** What the window needs after a theme is set before it has begun to repaint. */
const THEME_MS = 800;
/** What a drawn window needs, past `THEME_MS`, to show the other theme everywhere. */
const REPAINT_MS = 500;
/** Two frames this far apart and alike mean the window has stopped drawing. */
const STILL_MS = 250;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The screen as the virtual display holds it (`Xvfb -fbdir $VERN_XVFB_FBDIR`). */
const frame = (dir: string) => readFile(join(dir, "Xvfb_screen0"));

/** Waits until the window stops drawing: at least `floor` ms, at most `cap` ms (a spinner or a caret never stops). */
async function still(fbdir: string, floor: number, cap: number): Promise<void> {
  const end = Date.now() + cap;
  await sleep(Math.min(floor, cap));
  let last = await frame(fbdir);
  while (Date.now() + STILL_MS < end) {
    await sleep(STILL_MS);
    const next = await frame(fbdir);
    if (next.equals(last)) return;
    last = next;
  }
  await sleep(Math.max(0, end - Date.now()));
}

/**
 * Takes a picture of the VS Code window the test host runs in and returns the files written. It is the one helper
 * for walkthrough and README pictures (docs/walkthroughs/README.md). It reads the whole screen from Xvfb's
 * framebuffer file, so it only works under a virtual display: it refuses `DISPLAY=:0`/`:1` and a set `WAYLAND_DISPLAY` (on WSL that is the owner's desktop).
 * Without `VERN_XVFB_FBDIR` it returns [] and says so, unless `VERN_REQUIRE_SCREENSHOTS` is set (CI sets it).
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
  const fbdir = process.env.VERN_XVFB_FBDIR;
  if (!fbdir) {
    if (process.env.VERN_REQUIRE_SCREENSHOTS) throw new Error("VERN_XVFB_FBDIR is not set");
    console.log(`takeScreenshot(${name}): VERN_XVFB_FBDIR is not set, no picture`);
    return [];
  }
  const dir = options.dir ?? process.env.VERN_SCREENS_DIR ?? join(repoRoot, "test-results/screens");
  mkdirSync(dir, { recursive: true });
  const cfg = vscode.workspace.getConfiguration();
  const settle = options.settleMs ?? 1500;
  const shoot = async (file: string, floor: number, cap: number) => {
    // Settle first, then clear: a toast that appeared while the view drew ("preparing PanGloss") must not be in the picture.
    await still(fbdir, floor, cap);
    if (!options.keepNotifications) {
      await vscode.commands.executeCommand("notifications.clearAll");
      await vscode.commands.executeCommand("notifications.hideToasts");
    }
    await sleep(400);
    writeFileSync(file, encodePng(readXwd(await frame(fbdir))));
    return file;
  };
  const theme = options.theme;
  if (theme === undefined)
    return [
      await shoot(join(dir, `${name}.png`), options.drawMs ?? Math.min(settle, THEME_MS), settle),
    ];
  const before = cfg.get<string>("workbench.colorTheme");
  const themes: Theme[] = theme === "both" ? ["light", "dark"] : [theme];
  const written: string[] = [];
  try {
    for (const t of themes) {
      await cfg.update("workbench.colorTheme", THEME_NAME[t], vscode.ConfigurationTarget.Global);
      // The first theme waits for the view to draw: the second only for its repaint (#581).
      const cap = THEME_MS + (written.length ? Math.min(settle, REPAINT_MS) : settle);
      written.push(
        await shoot(
          join(dir, theme === "both" ? `${name}.${t}.png` : `${name}.png`),
          written.length ? THEME_MS : Math.max(THEME_MS, options.drawMs ?? 0),
          cap,
        ),
      );
    }
  } finally {
    await cfg.update("workbench.colorTheme", before, vscode.ConfigurationTarget.Global);
  }
  return written;
}

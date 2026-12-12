// Hover sweep (#237): rests the pointer, scrolls somewhere else and lets the hover timer fire, 70 times over a long
// document. Any uncaught error in the page fails the run. Before the guard in editor.ts about 1 in 9 rests threw
// "TypeError: Cannot read properties of null (reading 'length')" from CodeMirror's posAtCoords (scanTile).
//   node harness/hover-sweep.mjs <doc.fw.md>      (after `node harness/build.mjs`)
import { readFileSync } from "node:fs";
import { launch, open, serve } from "./lib.mjs";

const file = process.argv[2];
if (!file) {
  console.error("usage: hover-sweep.mjs <doc.fw.md>");
  process.exit(2);
}
const { server, url } = await serve();
const browser = await launch();
let bad = 0;
try {
  const { page } = await open(browser, url, readFileSync(file, "utf8"));
  await page.evaluate(() => {
    window.__errs = [];
    window.addEventListener("error", (e) => window.__errs.push(e.message));
  });
  await page.waitForTimeout(400);
  const steps = 70;
  for (let i = 0; i < steps; i++) {
    await page.mouse.move(500, 300);
    await page.mouse.move(520, 320);
    await page.evaluate((n) => {
      const v = window.__fwmd.view;
      const line = Math.min(n * 24 + 1, v.state.doc.lines);
      v.scrollDOM.scrollTop = v.lineBlockAt(v.state.doc.line(line).from).top;
    }, i);
    await page.waitForTimeout(450);
    const errs = await page.evaluate(() => window.__errs.splice(0));
    if (errs.length) {
      bad++;
      console.log(`scroll step ${i}: ${errs[0]}`);
    }
  }
  console.log(`${steps} rests, ${bad} with an uncaught error`);
} finally {
  await browser.close();
  server.close();
}
process.exit(bad === 0 ? 0 : 1);

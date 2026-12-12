// Screenshots of the live editor on a document.
// Usage: node shoot.mjs <doc.fw.md> <out-dir> <name> [--line N] [--cursor N] [--diag] [--hover]
//   --line N    scroll so line N is at the top;  --cursor N  put the caret on line N (focused: that line shows source)
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { launch, open, serve } from "./lib.mjs";

const args = process.argv.slice(2);
const flag = (n) => (args.includes(n) ? Number(args[args.indexOf(n) + 1]) : undefined);
const [file, outDir, name = "view"] = args;
mkdirSync(outDir, { recursive: true });
const { server, url } = await serve();
const browser = await launch();
try {
  const { page, context, errors } = await open(browser, url, readFileSync(file, "utf8"));
  await page.waitForTimeout(400);
  const cursor = flag("--cursor");
  const line = flag("--line");
  await page.evaluate(
    ([line, cursor]) => {
      const view = window.__fwmd.view;
      if (cursor !== undefined) {
        view.focus();
        view.dispatch({ selection: { anchor: view.state.doc.line(cursor).from } });
      }
      if (line !== undefined)
        view.scrollDOM.scrollTop = view.lineBlockAt(view.state.doc.line(line).from).top;
    },
    [line, cursor],
  );
  if (args.includes("--diag")) {
    const n = await page.evaluate(() => window.__host.diagnoseFwmd());
    await page.evaluate(() => window.__host.fakeSpell(["இருந்து", "அதிலிருந்து", "Corpus"]));
    console.log("fwmd findings:", n);
  }
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(outDir, `${name}.png`) });
  console.log("errors:", errors);
  await context.close();
} finally {
  await browser.close();
  server.close();
}

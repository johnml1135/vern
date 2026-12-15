// Shared by the harness scripts: a static server over dist/harness and a page opened on a document.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root =
  process.env.HARNESS_DIST ??
  join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "harness");
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
};

export function serve() {
  const server = createServer((req, res) => {
    const path = join(root, req.url === "/" ? "index.html" : (req.url ?? "").split("?")[0]);
    try {
      const body = readFileSync(path);
      res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, url: `http://127.0.0.1:${server.address().port}/` }),
    ),
  );
}

export const TAMIL = {
  vernacular: "ta",
  analysis: "en",
  writingSystems: {
    ta: { lang: "ta", dir: "ltr", font: "Noto Sans Tamil" },
    en: { lang: "en", dir: "ltr", font: "" },
    ar: { lang: "ar", dir: "rtl", font: "Scheherazade New" },
  },
};

/** Opens the harness on `text`. Resolves once the editor has laid out. */
export async function open(
  browser,
  url,
  text,
  { config = TAMIL, delay = 0, width = 1000, height = 800 } = {},
) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(
    ([t, c, d]) => {
      window.__FWMD_TEXT__ = t;
      window.__FWMD_CONFIG__ = c;
      window.__FWMD_DELAY__ = d;
      window.__FWMD_DEBUG__ = true;
      performance.mark("start");
    },
    [text, config, delay],
  );
  await page.goto(url);
  await page.waitForSelector(".cm-content .cm-line");
  return { page, context, errors };
}

export const launch = () => chromium.launch();

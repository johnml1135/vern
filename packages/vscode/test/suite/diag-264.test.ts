import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as vscode from "vscode";
import { WebviewDriver } from "./webview-driver.ts";

const root = resolve(__dirname, "../../../..");
const guides = join(root, "packages/fwmd/test/guides");
const read = (n: string) => readFileSync(join(guides, n), "utf8");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const within = <T>(p: Promise<T>, ms: number, what: string) =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${what} > ${ms} ms`)), ms))]);

type Prof = {
  nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number } }[];
  samples: number[];
  timeDeltas: number[];
};

function summarise(label: string, profile: Prof) {
  const self = new Map<number, number>();
  for (const [i, id] of profile.samples.entries())
    self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0));
  const byName = new Map<string, number>();
  const byUrl = new Map<string, number>();
  for (const n of profile.nodes) {
    const us = self.get(n.id) ?? 0;
    const u = n.callFrame.url.replace(/\?.*/, "").split("/").slice(-3).join("/");
    const k = `${n.callFrame.functionName || "(anon)"} ${u}:${n.callFrame.lineNumber}`;
    byName.set(k, (byName.get(k) ?? 0) + us);
    byUrl.set(u || "(native)", (byUrl.get(u || "(native)") ?? 0) + us);
  }
  const top = (m: Map<string, number>, n: number) =>
    [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, us]) => `${Math.round(us / 1000)}ms ${k}`);
  console.log(`DIAGPROF ${label} BYURL ${JSON.stringify(top(byUrl, 8))}`);
  console.log(`DIAGPROF ${label} TOP ${JSON.stringify(top(byName, 25))}`);
}

suite("diag 264 renderer", () => {
  test("renderer and page profile while a 5 MB Guide opens", async function () {
    this.timeout(240_000);
    const parts = ["export-small.fw.md", "mixed-scripts.fw.md", "phonology.fw.md"].map(read);
    const chunks: string[] = [];
    let size = 0;
    for (let i = 0; size < 5_000_000; i++) {
      const part = (parts[i % parts.length] ?? "").replace(/record: "[^"]*"/g, `record: "/lists/GDR/GDR-${i}"`);
      chunks.push(part);
      size += part.length + 1;
    }
    const file = join(mkdtempSync(join(tmpdir(), "vern-diag-")), "huge.fw.md");
    writeFileSync(file, chunks.join("\n"));
    const ext = vscode.extensions.getExtension("johnml1135.vern");
    await ext?.activate();
    const d = await WebviewDriver.connect();
    const bs = await d.browser.newBrowserCDPSession();
    const tg = async (tag: string) => {
      const { targetInfos } = (await within(bs.send("Target.getTargets"), 10_000, "getTargets")) as {
        targetInfos: { type: string; url: string }[];
      };
      console.log(`DIAGTARGETS ${tag} ${JSON.stringify(targetInfos.map((t) => `${t.type} ${t.url.slice(0, 70)}`))}`);
    };
    await tg("before");
    const cdp = await d.page.context().newCDPSession(d.page);
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 1000 });
    await cdp.send("Profiler.start");
    const t0 = Date.now();
    void vscode.commands.executeCommand("vscode.openWith", vscode.Uri.file(file), "vern.fwmdLive");
    // Ping the workbench renderer: how long does a trivial evaluate take?
    for (let s = 0; s < 14; s++) {
      await sleep(3000);
      const p0 = Date.now();
      let ping = "timeout";
      try {
        await within(d.page.evaluate(() => 1), 8000, "ping");
        ping = `${Date.now() - p0}ms`;
      } catch {}
      let frames = "";
      try {
        frames = JSON.stringify(
          d.page.frames().map((f) => `${f.url().slice(0, 40)}|cm=${f.isDetached()}`).slice(0, 6),
        );
      } catch {}
      console.log(`DIAGPING t=${Date.now() - t0}ms ping=${ping} frames=${frames}`);
    }
    await tg("during");
    try {
      const { profile } = (await within(cdp.send("Profiler.stop"), 60_000, "Profiler.stop")) as { profile: Prof };
      summarise("workbench", profile);
    } catch (e) {
      console.log(`DIAGPROF stop failed ${e}`);
    }
    // The webview frame(s): ask for their own session (an out-of-process frame has one) and a long-task count.
    for (const f of d.page.frames()) {
      if (!f.url().includes("vscode-webview")) continue;
      console.log(`DIAGFRAME ${f.url().slice(0, 90)}`);
      try {
        const n = await within(f.evaluate(() => document.querySelectorAll(".cm-line").length), 8000, "frame eval");
        console.log(`DIAGFRAME cm-lines=${n}`);
      } catch (e) {
        console.log(`DIAGFRAME eval failed ${e}`);
      }
    }
    await d.close();
  });
});

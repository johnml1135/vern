// The browser harness's stand-in for VS Code: `acquireVsCodeApi`, the extension host's sync session on a simulated
// document, and a few knobs for the measuring script. The page's own script is the real webview bundle.
import { parse } from "@vern/fwmd";
import { indonesianWs, membaca } from "@vern/ui/sample";
import { hoverHtml } from "../../vscode/src/hover-text.ts";
import {
  DEFAULT_CONFIG,
  type LiveConfig,
  type Request,
  type Response,
  SimHost,
  type WireDiagnostic,
} from "../src/index.ts";

declare global {
  interface Window {
    __FWMD_TEXT__?: string;
    __FWMD_CONFIG__?: Partial<LiveConfig>;
    __FWMD_DELAY__?: number;
    __host?: SimHost & HarnessKnobs;
    acquireVsCodeApi?: () => { postMessage(m: unknown): void };
  }
}

interface HarnessKnobs {
  diagnoseFwmd(): number;
  fakeSpell(words: string[]): number;
}

const config: LiveConfig = { ...DEFAULT_CONFIG, ...window.__FWMD_CONFIG__ };
let sim: SimHost & HarnessKnobs;

async function answer(r: Request): Promise<Response> {
  switch (r.method) {
    case "hover":
      // The real analysis hover, drawn from the sample analysis of "membaca" for every word: no engine here.
      return { method: "hover", html: [hoverHtml(membaca, indonesianWs, "#")] };
    case "codeActions":
      return {
        method: "codeActions",
        actions: [
          { index: 0, title: "Fix to the first suggestion" },
          { index: 1, title: "Ignore word" },
        ],
      };
    case "runAction":
      sim.externalEdit([
        { start: { line: 0, character: 0 }, end: { line: 0, character: 0 }, text: "" },
      ]);
      return { method: "runAction", done: true };
  }
}

const base = new SimHost(window.__FWMD_TEXT__ ?? "", {
  config,
  applyDelayMs: window.__FWMD_DELAY__ ?? 0,
  answer,
});
const knobs: HarnessKnobs = {
  /** The same findings the extension's diagnostics give a Guide (`fwmd.*`), as squiggles. */
  diagnoseFwmd() {
    const found = parse(base.text, {}).findings;
    base.diagnostics = [
      ...base.diagnostics.filter((d) => d.source !== "fwmd"),
      ...found.map(
        (f): WireDiagnostic => ({
          start: f.range.start,
          end: f.range.end,
          severity: f.severity === "error" ? 1 : f.severity === "warning" ? 2 : 4,
          message: f.message,
          source: "fwmd",
          code: f.id,
        }),
      ),
    ];
    base.session.sendDiagnostics();
    return found.length;
  },
  /** Stand-in for the spell checker's information squiggles on given words (first occurrence of each). */
  fakeSpell(words) {
    const lines = base.text.split("\n");
    const out: WireDiagnostic[] = [];
    for (const w of words)
      lines.some((l, line) => {
        const at = l.indexOf(w);
        if (at < 0) return false;
        out.push({
          start: { line, character: at },
          end: { line, character: at + w.length },
          severity: 3,
          message: `"${w}" is not recognized by the project's grammar`,
          source: "vern spell",
        });
        return true;
      });
    base.diagnostics = [...base.diagnostics.filter((d) => d.source !== "vern spell"), ...out];
    base.session.sendDiagnostics();
    return out.length;
  },
};
sim = Object.assign(base, knobs);
sim.toWeb = (m) => window.postMessage(m, "*");
window.__host = sim;
window.acquireVsCodeApi = () => ({ postMessage: (m) => void sim.receive(m as never) });

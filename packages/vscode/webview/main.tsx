import type { WordAnalysis } from "@vern/engine";
import { AnalysisCard, createRpcClient } from "@vern/ui";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

declare function acquireVsCodeApi(): { postMessage(m: unknown): void };
const vscode = acquireVsCodeApi();

const rpc = createRpcClient(
  (m) => vscode.postMessage(m),
  (cb) => {
    const on = (e: MessageEvent) => cb(e.data);
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  },
);

function App() {
  const [analysis, setAnalysis] = useState<WordAnalysis | undefined>();
  const [error, setError] = useState<string | undefined>();
  useEffect(() => {
    rpc.call("analysis.current", undefined).then(
      (a) => (a ? setAnalysis(a) : setError("No analysis yet.")),
      (e: Error) => setError(e.message),
    );
  }, []);
  if (error) return <p role="alert">{error}</p>;
  return analysis ? <AnalysisCard analysis={analysis} /> : <p>Loading...</p>;
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);

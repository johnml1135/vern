import { AnalysisPanel, createRpcClient, type PanelState } from "@vern/ui";
import { useCallback, useEffect, useState } from "react";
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
  const [state, setState] = useState<PanelState | undefined>();
  const [error, setError] = useState<string | undefined>();
  const refresh = useCallback(() => {
    rpc.call("analysis.current", undefined).then(
      (s) => {
        setState(s);
        setError(undefined);
      },
      (e: Error) => setError(e.message),
    );
  }, []);
  useEffect(() => {
    refresh();
    // The host posts this when the word, selection or progress changed.
    const on = (e: MessageEvent) => {
      if ((e.data as { type?: string } | null)?.type === "vern.changed") refresh();
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, [refresh]);
  if (error) return <p role="alert">{error}</p>;
  if (!state) return <p>Loading...</p>;
  return (
    <AnalysisPanel
      state={state}
      loadEntry={(id) => rpc.call("entry.get", { id })}
      onCopyLink={async (link) => void (await rpc.call("link.copy", { link }))}
      onShowWord={(word) => void rpc.call("analysis.show", { word })}
    />
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);

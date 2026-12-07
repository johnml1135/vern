import { createRpcClient, type GuidePreview, GuideView } from "@vern/ui";
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

declare function acquireVsCodeApi(): { postMessage(m: unknown): void };
const vscode = acquireVsCodeApi();

const listeners = new Set<(m: unknown) => void>();
window.addEventListener("message", (e: MessageEvent) => {
  for (const l of listeners) l(e.data);
});
const rpc = createRpcClient(
  (m) => vscode.postMessage(m),
  (cb) => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
);

function App() {
  const [preview, setPreview] = useState<GuidePreview | undefined>();
  const [error, setError] = useState<string | undefined>();
  const load = useCallback(() => {
    rpc.call("guide.current", undefined).then(
      (p) => {
        setPreview(p);
        setError(p ? undefined : "Open a Guide draft (*.fw.md) to preview it.");
      },
      (e: Error) => setError(e.message),
    );
  }, []);
  useEffect(() => {
    load();
    // The host says the buffer changed; the document itself comes through the RPC.
    const on = (m: unknown) => {
      if ((m as { type?: string } | null)?.type === "guide.changed") load();
    };
    listeners.add(on);
    return () => void listeners.delete(on);
  }, [load]);
  if (error) return <p role="status">{error}</p>;
  return preview ? <GuideView document={preview.document} /> : <p>Loading...</p>;
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);

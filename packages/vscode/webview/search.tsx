import { createRpcClient, type SearchState, SearchView } from "@vern/ui";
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
  const [state, setState] = useState<SearchState | undefined>();
  const [error, setError] = useState<string | undefined>();
  const refresh = useCallback(() => {
    rpc.call("search.current", undefined).then(
      (s) => {
        setState(s);
        setError(undefined);
      },
      (e: Error) => setError(e.message),
    );
  }, []);
  useEffect(() => {
    refresh();
    // The host posts this when the search started, finished or was cancelled.
    const on = (e: MessageEvent) => {
      if ((e.data as { type?: string } | null)?.type === "vern.changed") refresh();
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, [refresh]);
  if (error) return <p role="alert">{error}</p>;
  if (!state) return <p>Loading...</p>;
  return (
    <SearchView
      // A new run replaces the input's draft with its own query.
      key={state.query}
      state={state}
      onRun={(query) => void rpc.call("search.run", { query })}
      onCancel={() => void rpc.call("search.cancel", undefined)}
      onOpen={(occurrence) => void rpc.call("occurrence.open", { occurrence })}
    />
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);

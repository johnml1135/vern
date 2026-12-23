import { type RootFinderState, RootFinderView } from "@vern/ui";
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { onHostMessage, rpc } from "./host-rpc.ts";

function App() {
  const [state, setState] = useState<RootFinderState | undefined>();
  const [error, setError] = useState<string | undefined>();
  const refresh = useCallback(() => {
    rpc.call("roots.current", undefined).then(
      (s) => {
        setState(s);
        setError(undefined);
      },
      (e: Error) => setError(e.message),
    );
  }, []);
  useEffect(() => {
    refresh();
    // The host posts this as the count, the rows or an accept moved.
    return onHostMessage((m) => {
      if ((m as { type?: string } | null)?.type === "vern.changed") refresh();
    });
  }, [refresh]);
  // A stable callback: the view debounces on it.
  const onFilter = useCallback(
    (f: { pattern: string; caseInsensitive: boolean; project?: string }) =>
      void rpc.call("roots.filter", f),
    [],
  );
  if (error) return <p role="alert">{error}</p>;
  if (!state) return <p>Loading...</p>;
  return (
    <RootFinderView
      state={state}
      onFilter={onFilter}
      onRun={() => void rpc.call("roots.run", undefined)}
      onCancel={() => void rpc.call("roots.cancel", undefined)}
      onAccept={(project, items) => void rpc.call("roots.accept", { project, items })}
      onReject={(project, keys) => void rpc.call("roots.reject", { project, keys })}
      onIgnore={(project, keys) => void rpc.call("roots.ignore", { project, keys })}
    />
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);

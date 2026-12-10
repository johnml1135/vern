import { type HostPush, type SearchState, SearchView } from "@vern/ui";
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { onHostMessage, rpc } from "./host-rpc.ts";

function App() {
  const [state, setState] = useState<SearchState | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [focusTick, setFocusTick] = useState(0);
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
    return onHostMessage((m) => {
      const type = (m as HostPush | null)?.type;
      if (type === "vern.changed") refresh();
      // The host posts this when the view is revealed: the cursor goes to the query box.
      if (type === "vern.focus") setFocusTick((n) => n + 1);
    });
  }, [refresh]);
  if (error) return <p role="alert">{error}</p>;
  if (!state) return <p>Loading...</p>;
  return (
    <SearchView
      // A new run replaces the input's draft with its own query.
      key={state.query}
      state={state}
      focusTick={focusTick}
      onRun={(query) => void rpc.call("search.run", { query })}
      onCancel={() => void rpc.call("search.cancel", undefined)}
      onEntries={(q) => rpc.call("search.entries", q)}
      onOpen={(occurrence) => void rpc.call("occurrence.open", { occurrence })}
    />
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);

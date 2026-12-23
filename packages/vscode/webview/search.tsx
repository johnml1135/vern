import { type HostPush, type SearchState, SearchView } from "@vern/ui";
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { onHostMessage, rpc } from "./host-rpc.ts";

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
    return onHostMessage((m) => {
      if ((m as HostPush | null)?.type === "vern.changed") refresh();
    });
  }, [refresh]);
  if (error) return <p role="alert">{error}</p>;
  if (!state) return <p>Loading...</p>;
  return (
    <SearchView
      // A new run replaces the input's draft with its own query. A project change rewrites `query` and keeps the draft.
      key={state.draft ?? 0}
      state={state}
      onRun={(query) => void rpc.call("search.run", { query })}
      onCancel={() => void rpc.call("search.cancel", undefined)}
      onScope={(kind) => void rpc.call("search.scope", { kind })}
      onExport={(action) => void rpc.call("search.export", { action })}
      onTrace={(hits) => void rpc.call("search.trace", { hits })}
      onEntries={(q) => rpc.call("search.entries", q)}
      onMorphemes={(params) => rpc.call("search.morphemes", params)}
      onEntryGet={(id) => rpc.call("entry.get", { id })}
      onOpen={(occurrence) => void rpc.call("occurrence.open", { occurrence })}
    />
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);

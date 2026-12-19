import { type BuildWordState, BuildWordView, type HostPush } from "@vern/ui";
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { onHostMessage, rpc } from "./host-rpc.ts";

function App() {
  const [state, setState] = useState<BuildWordState | undefined>();
  const [error, setError] = useState<string | undefined>();
  const refresh = useCallback(() => {
    rpc.call("buildWord.current", undefined).then(
      (s) => {
        setState(s);
        setError(undefined);
      },
      (e: Error) => setError(e.message),
    );
  }, []);
  useEffect(() => {
    refresh();
    return onHostMessage((m) => {
      if ((m as HostPush | null)?.type === "vern.changed") refresh();
    });
  }, [refresh]);
  if (error) return <p role="alert">{error}</p>;
  if (!state) return <p>Loading...</p>;
  const onFail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  return (
    <BuildWordView
      state={state}
      onSetRoot={(root) => void rpc.call("buildWord.setRoot", { root }).catch(onFail)}
      onSetAffixes={(affixes) => void rpc.call("buildWord.setAffixes", { affixes }).catch(onFail)}
      onSearchMorphemes={(params) => rpc.call("search.morphemes", params)}
      onEntryGet={(id) => rpc.call("entry.get", { id })}
      onCopy={(text) => void rpc.call("buildWord.copy", { text }).catch(onFail)}
      onSearchWord={(query) => void rpc.call("buildWord.search", { query }).catch(onFail)}
    />
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);

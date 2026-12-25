import { AnalysisPanel, type PanelState } from "@vern/ui";
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { onHostMessage, rpc } from "./host-rpc.ts";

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
    return onHostMessage((m) => {
      if ((m as { type?: string } | null)?.type === "vern.changed") refresh();
    });
  }, [refresh]);
  if (error) return <p role="alert">{error}</p>;
  if (!state) return <p>Loading...</p>;
  return (
    <AnalysisPanel
      state={state}
      loadEntry={(id) => rpc.call("entry.get", { id })}
      onCopyLink={async (link) => void (await rpc.call("link.copy", { link }))}
      onEditStems={() => void rpc.call("stems.edit", undefined)}
      onUpdateStem={(id) => void rpc.call("stems.update", { id })}
      onRemoveStem={(id) => void rpc.call("stems.remove", { id })}
      onShowWord={(word, project) =>
        void rpc.call("analysis.show", { word, ...(project ? { project } : {}) })
      }
    />
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);

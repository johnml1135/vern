import {
  applyGlossesPayload,
  type GlossBufferState,
  type HostPush,
  type InterlinearDocPayload,
  type InterlinearStatusPayload,
  InterlinearView,
} from "@vern/ui";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { onHostMessage, rpc } from "./host-rpc.ts";

function App() {
  const [doc, setDoc] = useState<InterlinearDocPayload | undefined>();
  const [buffer, setBuffer] = useState<GlossBufferState>({
    generation: 0,
    version: -1,
    glosses: {},
  });
  const [status, setStatus] = useState<InterlinearStatusPayload>({
    busy: false,
    glossed: 0,
    total: 0,
  });
  const [error, setError] = useState<string | undefined>();
  const projectRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    const off = onHostMessage((raw) => {
      const msg = raw as HostPush | null;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "interlinear.doc") {
        const next = msg.payload;
        const projectChanged = next.project !== projectRef.current;
        projectRef.current = next.project;
        setDoc(next);
        setBuffer((prev) => ({
          generation: prev.generation,
          version: next.version,
          glosses: !next.hasProject || projectChanged ? {} : prev.glosses,
        }));
        setError(undefined);
      } else if (msg.type === "interlinear.glosses") {
        setBuffer((prev) => applyGlossesPayload(prev, msg.payload));
      } else if (msg.type === "interlinear.status") {
        setStatus(msg.payload);
      }
    });
    void rpc.call("interlinear.ready", undefined).catch((e: unknown) => {
      setError(e instanceof Error ? e.message : String(e));
    });
    return off;
  }, []);

  if (error) return <p role="alert">{error}</p>;
  if (!doc) return <p>Loading interlinear view…</p>;

  const onFail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));

  return (
    <InterlinearView
      doc={doc}
      glosses={buffer.glosses}
      status={status}
      onSetMode={(mode) => void rpc.call("interlinear.setMode", { mode }).catch(onFail)}
      onClose={() => void rpc.call("interlinear.close", undefined).catch(onFail)}
      onEdit={(edit) => void rpc.call("interlinear.edit", edit).catch(onFail)}
      onVisibleLines={(startLine, endLine) =>
        void rpc.call("interlinear.visibleLines", { startLine, endLine }).catch(() => undefined)
      }
    />
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);

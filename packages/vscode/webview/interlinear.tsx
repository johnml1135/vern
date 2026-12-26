import {
  type HostPush,
  type InterlinearDocPayload,
  type InterlinearStatusPayload,
  InterlinearView,
  type InterlinearWordState,
} from "@vern/ui";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { onHostMessage, rpc } from "./host-rpc.ts";

function App() {
  const [doc, setDoc] = useState<InterlinearDocPayload | undefined>();
  const [glosses, setGlosses] = useState<Record<string, InterlinearWordState>>({});
  const [status, setStatus] = useState<InterlinearStatusPayload>({
    busy: false,
    glossed: 0,
    total: 0,
  });
  const [error, setError] = useState<string | undefined>();
  const docVersionRef = useRef<number>(-1);
  const projectRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    const off = onHostMessage((raw) => {
      const msg = raw as HostPush | null;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "interlinear.doc") {
        const next = msg.payload;
        const projectChanged = next.project !== projectRef.current;
        docVersionRef.current = next.version;
        projectRef.current = next.project;
        setDoc(next);
        if (!next.hasProject || projectChanged) {
          setGlosses({});
        }
        setError(undefined);
      } else if (msg.type === "interlinear.glosses") {
        if (msg.payload.version !== docVersionRef.current) return;
        setGlosses((prev) => ({ ...prev, ...msg.payload.entries }));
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
      glosses={glosses}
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

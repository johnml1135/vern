import {
  checksForRevision,
  type GuideChecksReply,
  type GuidePreview,
  type GuideQueriesReply,
  GuideView,
  queriesForRevision,
} from "@vern/ui";
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { onHostMessage, rpc } from "./host-rpc.ts";

// A scroll the host asked for must not be reported back as the reader's own.
let quietUntil = 0;
const quiet = () => {
  quietUntil = Date.now() + 250;
};

let seq = 0;
let pendingBlock: number | undefined;
function applyPending(): void {
  if (pendingBlock === undefined) return;
  const el = document.querySelector<HTMLElement>(`[data-block="${pendingBlock}"]`);
  if (!el) return;
  pendingBlock = undefined;
  quiet();
  window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY });
}

function App() {
  const [preview, setPreview] = useState<GuidePreview | undefined>();
  const [checks, setChecks] = useState<GuideChecksReply | undefined>();
  const [queries, setQueries] = useState<GuideQueriesReply | undefined>();
  const [checkError, setCheckError] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();
  const load = useCallback(() => {
    rpc.call("guide.current", undefined).then(
      (p) => {
        setPreview(p);
        setError(p ? undefined : "Open a Guide working copy (*.fw.md) to preview it.");
        // The engine's checks are slower than the text; the preview shows first and they follow.
        if (p) {
          const mine = ++seq;
          const revision = p.revision;
          // Block numbers of an older working copy would mark the wrong blocks.
          setChecks(undefined);
          setCheckError(undefined);
          setQueries(undefined);
          rpc.call("guide.queries", { revision, uri: p.uri }).then(
            (q) => {
              if (mine === seq) setQueries(q);
            },
            (e: Error) => {
              if (mine === seq) setCheckError(e.message);
            },
          );
          rpc.call("guide.checks", { revision, uri: p.uri }).then(
            (c) => {
              if (mine === seq) setChecks(c);
            },
            (e: Error) => {
              if (mine === seq) setCheckError(e.message);
            },
          );
        }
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
    return onHostMessage(on);
  }, [load]);
  useEffect(() => {
    // Editor -> preview: the host names the top-level block at the top of the editor.
    const on = (m: unknown) => {
      const msg = m as { type?: string; block?: number } | null;
      if (msg?.type !== "guide.scroll" || typeof msg.block !== "number") return;
      pendingBlock = msg.block;
      applyPending();
    };
    return onHostMessage(on);
  }, []);
  // A scroll that arrives before the document has rendered waits for it.
  useEffect(() => {
    if (preview) applyPending();
  }, [preview]);
  useEffect(() => {
    // Preview -> editor: report the first block still on screen once the scrolling pauses.
    let t: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      if (Date.now() < quietUntil) return;
      if (t) clearTimeout(t);
      t = setTimeout(() => {
        const blocks = [...document.querySelectorAll<HTMLElement>("[data-block]")];
        const first = blocks.find((b) => b.getBoundingClientRect().bottom > 1);
        if (first) void rpc.call("guide.reveal", { block: Number(first.dataset.block) });
      }, 80);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  if (error) return <p role="status">{error}</p>;
  if (!preview) return <p>Loading...</p>;
  // Checks of another revision would mark the wrong blocks.
  const current = checksForRevision(checks, preview);
  return (
    <>
      {checkError ? <p role="status">Engine check failed: {checkError}</p> : null}
      <GuideView
        document={preview.document}
        checks={current}
        references={preview.references}
        queries={queriesForRevision(queries, preview)}
        onRunChecks={() => rpc.call("guide.run", undefined)}
      />
    </>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);

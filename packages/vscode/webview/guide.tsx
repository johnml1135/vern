import type { GuideChecks } from "@vern/fwmd";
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
  const [checks, setChecks] = useState<GuideChecks | undefined>();
  const [error, setError] = useState<string | undefined>();
  const load = useCallback(() => {
    rpc.call("guide.current", undefined).then(
      (p) => {
        setPreview(p);
        setError(p ? undefined : "Open a Guide draft (*.fw.md) to preview it.");
        // The engine's checks are slower than the text; the preview shows first and they follow.
        if (p) {
          const mine = ++seq;
          // Block numbers of an older draft would mark the wrong blocks.
          setChecks(undefined);
          rpc.call("guide.checks", undefined).then(
            (c) => {
              if (mine === seq) setChecks(c);
            },
            () => setChecks(undefined),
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
    listeners.add(on);
    return () => void listeners.delete(on);
  }, [load]);
  useEffect(() => {
    // Editor -> preview: the host names the top-level block at the top of the editor.
    const on = (m: unknown) => {
      const msg = m as { type?: string; block?: number } | null;
      if (msg?.type !== "guide.scroll" || typeof msg.block !== "number") return;
      pendingBlock = msg.block;
      applyPending();
    };
    listeners.add(on);
    return () => void listeners.delete(on);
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
  return preview ? <GuideView document={preview.document} checks={checks} /> : <p>Loading...</p>;
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);

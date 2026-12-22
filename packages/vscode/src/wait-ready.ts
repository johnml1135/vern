import type { PanGlossEngine } from "@vern/engine";

/**
 * Sends to every engine, side by side, and waits only for those that are ready, so nothing a person does waits for a
 * grammar to load. One still loading is sent too; `late` gets its answer when it comes. `send` must not reject.
 */
export async function awaitReady<E extends { engine: PanGlossEngine }, R>(
  engines: readonly E[],
  send: (engine: E) => Promise<R>,
  late: (answer: R) => unknown,
): Promise<R[]> {
  const loading = engines.filter((e) => e.engine.state.kind === "loading");
  for (const e of loading) void send(e).then(late);
  return Promise.all(engines.filter((e) => !loading.includes(e)).map(send));
}

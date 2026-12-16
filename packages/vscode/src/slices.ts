import { yieldToLoop } from "@vern/engine";

/** Most items one slice handles, so what one slice does is bounded by count and not only by the clock (#442). */
export const SLICE_ITEMS = 2_000;
/** How long the host may be held before the event loop gets a turn. */
export const SLICE_MS = 15;

export interface SliceClock {
  now(): number;
  yield(): Promise<void>;
}

const realClock: SliceClock = { now: () => performance.now(), yield: yieldToLoop };

/**
 * `work` on `items` in slices of at most `size`, with a turn of the event loop between slices once `SLICE_MS` have passed
 * since the last turn. After each turn `stale` is asked: a pass for text that has changed, a document that has closed
 * or a run that was cancelled stops there and gives `undefined`, so nothing half-made is used. Items that fit in one
 * slice never wait for the loop and never ask `stale`: the caller has just checked. `stale` is asked only after a turn, so a
 * pass that finishes without one is never checked: the caller publishes at once after the last slice, in the same turn.
 * A slice is bounded by items, so it is cheap only if each item is: one 1 MB unbroken span is one heavy item.
 */
export async function inSlices<T>(
  items: readonly T[],
  work: (slice: T[]) => void,
  stale: () => boolean,
  clock: SliceClock = realClock,
  size: number = SLICE_ITEMS,
): Promise<boolean> {
  let turn = clock.now();
  for (let at = 0; at < items.length; at += size) {
    if (at > 0 && clock.now() - turn >= SLICE_MS) {
      await clock.yield();
      if (stale()) return false;
      turn = clock.now();
    }
    work(items.slice(at, at + size));
  }
  return true;
}

/** How long to wait between the extra samples, so that they span longer than a short slow spell. */
const APART_MS = 250;

export interface Warm {
  median: number;
  samples: number[];
}

const medianOf = (samples: readonly number[]) =>
  [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)] as number;

/**
 * The median of three latency samples. Only when that is over the budget, six more are taken a short pause apart and
 * the median of all nine counts: a shared runner can be slow for a few hundred milliseconds (#609), a slower search
 * stays slow.
 */
export async function warmMedian(
  sample: () => Promise<number>,
  budgetMs: number,
  pause: () => Promise<unknown> = () => new Promise((r) => setTimeout(r, APART_MS)),
): Promise<Warm> {
  const samples: number[] = [];
  for (let i = 0; i < 3; i++) samples.push(await sample());
  if (medianOf(samples) >= budgetMs)
    for (let i = 0; i < 6; i++) {
      await pause();
      samples.push(await sample());
    }
  return { median: medianOf(samples), samples };
}

/** How long to wait between the extra bursts, so that they span longer than a short slow spell. */
const APART_MS = 250;

export interface Warm {
  median: number;
  samples: number[];
}

const medianOf = (samples: readonly number[]) =>
  [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)] as number;

/**
 * The median of a burst of three latency samples taken back to back. Only when that is over the budget, two more bursts
 * are taken, a short pause before each, and the median of the three bursts' medians counts: a shared runner can be slow
 * for a few hundred milliseconds (#609), a slower search stays slow. Back to back inside each burst, so that a search
 * slowed by the one before it is still measured.
 */
export async function warmMedian(
  sample: () => Promise<number>,
  budgetMs: number,
  pause: () => Promise<unknown> = () => new Promise((r) => setTimeout(r, APART_MS)),
): Promise<Warm> {
  const samples: number[] = [];
  const burst = async () => {
    const taken: number[] = [];
    for (let i = 0; i < 3; i++) taken.push(await sample());
    samples.push(...taken);
    return medianOf(taken);
  };
  const medians = [await burst()];
  if ((medians[0] as number) >= budgetMs)
    for (let i = 0; i < 2; i++) {
      await pause();
      medians.push(await burst());
    }
  return { median: medianOf(medians), samples };
}

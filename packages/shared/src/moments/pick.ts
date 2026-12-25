/**
 * Weighted random pick from the eligible pool. Randomness is injected so tests
 * are deterministic. Hosts pick once when the home view becomes eligible, keep
 * the pick while it stays mounted, and record it as last shown.
 */
import type { Moment } from "@bigbud/contracts/moments/feed";

export interface PickMomentOptions {
  /** Returns a number in `[0, 1)`, like `Math.random`. */
  readonly random: () => number;
  /** Excluded when another moment is eligible, so the same one never shows twice in a row. */
  readonly lastShownId?: string | undefined;
}

/** A missing weight counts as 1. */
export const momentWeight = (moment: Moment): number => moment.weight ?? 1;

export function pickMoment(
  eligible: readonly Moment[],
  { random, lastShownId }: PickMomentOptions,
): Moment | undefined {
  const withoutLast = eligible.filter((moment) => moment.id !== lastShownId);
  const candidates = withoutLast.length > 0 ? withoutLast : eligible;
  const total = candidates.reduce((sum, moment) => sum + momentWeight(moment), 0);
  if (total <= 0) return undefined;
  // Clamp so a misbehaving `random` (returning 1 or more) still lands on the last candidate.
  let remaining = Math.min(Math.max(random(), 0), 1 - Number.EPSILON) * total;
  for (const candidate of candidates) {
    remaining -= momentWeight(candidate);
    if (remaining < 0) return candidate;
  }
  return candidates.at(-1);
}

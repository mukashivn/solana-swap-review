const MAX_ENTRIES = 500;
const POSITIVE_TTL_MS = 24 * 3_600_000;
const NEGATIVE_TTL_MS = 10 * 60_000;

type WindowMinutes = 15 | 60;

export interface DirectionCacheKey {
  readonly poolAddress: string;
  readonly baseMint: string;
  readonly quoteMint: string;
}

export type DirectionNegativeReason = 'NO_RECENT_SWAPS' | 'SWAPS_DISAGREE' | 'SWAP_PAIR_MISMATCH';
export type DirectionOutcome = 'verified' | DirectionNegativeReason | 'NEAR_PARITY' | 'CHECK_SKIPPED' | 'CHECK_UNAVAILABLE' | 'late';

export type DirectionCacheVerdict =
  | { readonly kind: 'verified'; readonly checkedAtMs: number }
  | {
    readonly kind: 'negative'; readonly reason: DirectionNegativeReason;
    readonly windowMinutes: WindowMinutes; readonly checkedAtMs: number;
  };

function orderedKey({ poolAddress, baseMint, quoteMint }: DirectionCacheKey): string {
  return JSON.stringify([poolAddress, baseMint, quoteMint]);
}

/** Per-isolate cache holding verdicts only, keyed in discovery orientation (not sell/buy order). */
export class DirectionCache {
  readonly #entries = new Map<string, DirectionCacheVerdict>();

  get size(): number {
    return this.#entries.size;
  }

  get(key: DirectionCacheKey, windowMinutes: WindowMinutes, nowMs: number): DirectionCacheVerdict | undefined {
    const id = orderedKey(key);
    const verdict = this.#entries.get(id);
    if (!verdict) return undefined;
    const ttlMs = verdict.kind === 'verified' ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;
    if (nowMs - verdict.checkedAtMs >= ttlMs) {
      this.#entries.delete(id);
      return undefined;
    }
    if (verdict.kind === 'negative' && verdict.windowMinutes !== windowMinutes) return undefined;
    return verdict;
  }

  set(key: DirectionCacheKey, windowMinutes: WindowMinutes, outcome: DirectionOutcome, checkedAtMs: number): void {
    let verdict: DirectionCacheVerdict;
    switch (outcome) {
      case 'verified':
        verdict = { kind: 'verified', checkedAtMs };
        break;
      case 'NO_RECENT_SWAPS':
      case 'SWAPS_DISAGREE':
      case 'SWAP_PAIR_MISMATCH':
        verdict = { kind: 'negative', reason: outcome, windowMinutes, checkedAtMs };
        break;
      default:
        return;
    }

    const id = orderedKey(key);
    this.#entries.delete(id);
    if (this.#entries.size >= MAX_ENTRIES) {
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    this.#entries.set(id, verdict);
  }
}

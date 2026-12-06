import { describe, expect, it } from 'vitest';
import { DirectionCache } from '../../src/cache/directionCache';

const key = { poolAddress: 'pool', baseMint: 'base', quoteMint: 'quote' };
const HOUR = 3_600_000;

describe('runtime direction verdict cache', () => {
  it('keys by ordered discovery mints and pool, independent of sell direction', () => {
    const cache = new DirectionCache();
    // The caller always passes discovery orientation, even when the user sells quote.
    cache.set({ ...key, sellMint: key.baseMint } as typeof key, 15, 'verified', 10);
    expect(cache.get({ ...key, sellMint: key.quoteMint } as typeof key, 60, 11)).toEqual({ kind: 'verified', checkedAtMs: 10 });
    expect(cache.get({ ...key, baseMint: key.quoteMint, quoteMint: key.baseMint }, 15, 11)).toBeUndefined();
    expect(cache.get({ ...key, poolAddress: 'other' }, 15, 11)).toBeUndefined();
  });

  it('keeps positive verdicts across both windows for 24 hours without renewal on hit', () => {
    const cache = new DirectionCache();
    cache.set(key, 15, 'verified', 1);
    expect(cache.get(key, 60, 24 * HOUR)).toEqual({ kind: 'verified', checkedAtMs: 1 });
    expect(cache.get(key, 15, 24 * HOUR + 1)).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it.each(['NO_RECENT_SWAPS', 'SWAPS_DISAGREE', 'SWAP_PAIR_MISMATCH'] as const)('caches %s for ten minutes in its stored window', (reason) => {
    const cache = new DirectionCache();
    cache.set(key, 15, reason, 1);
    expect(cache.get(key, 60, 2)).toBeUndefined();
    expect(cache.get(key, 15, 600_000)).toEqual({ kind: 'negative', reason, windowMinutes: 15, checkedAtMs: 1 });
    expect(cache.get(key, 15, 600_001)).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it('replaces a 15-minute negative with a 60-minute negative for the same key', () => {
    const cache = new DirectionCache();
    cache.set(key, 15, 'NO_RECENT_SWAPS', 1);
    cache.set(key, 60, 'SWAPS_DISAGREE', 2);
    expect(cache.size).toBe(1);
    expect(cache.get(key, 60, 3)).toEqual({ kind: 'negative', reason: 'SWAPS_DISAGREE', windowMinutes: 60, checkedAtMs: 2 });
    expect(cache.get(key, 15, 3)).toBeUndefined();
    expect(cache.size).toBe(1);
  });

  it('evicts oldest insertion at 500 entries regardless of lookup recency', () => {
    const cache = new DirectionCache();
    const pool = (i: number) => ({ ...key, poolAddress: String(i) });
    for (let i = 0; i < 500; i++) cache.set(pool(i), 15, 'verified', i);
    expect(cache.get(pool(0), 15, 500)?.kind).toBe('verified');
    cache.set(pool(500), 15, 'verified', 500);
    expect(cache.size).toBe(500);
    expect(cache.get(pool(0), 15, 500)).toBeUndefined();
    expect(cache.get(pool(1), 15, 500)?.kind).toBe('verified');
  });

  it('starts empty in a fresh isolate', () => {
    const cache = new DirectionCache();
    cache.set(key, 15, 'verified', 1);
    expect(new DirectionCache().get(key, 15, 2)).toBeUndefined();
  });

  it.each(['NEAR_PARITY', 'CHECK_SKIPPED', 'CHECK_UNAVAILABLE', 'late'] as const)('does not store or replace a verdict with %s', (outcome) => {
    const cache = new DirectionCache();
    cache.set(key, 15, outcome, 1);
    expect(cache.size).toBe(0);
    cache.set(key, 15, 'verified', 2);
    cache.set(key, 15, outcome, 3);
    expect(cache.get(key, 15, 4)).toEqual({ kind: 'verified', checkedAtMs: 2 });
  });
});

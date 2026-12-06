import { describe, expect, it } from 'vitest';
import manifest from '../../../../shared/verified-pairs.json';
import { PAIR_ORIENTATION_MODES, unorderedPairKey } from '../../src/domain/pairComparison';

describe('shared verified pair manifest parity (T016)', () => {
  it('matches the Worker orientation registry exactly, pair by pair and pool by pool', () => {
    const fromRegistry = new Map<string, Set<string>>();
    for (const entry of PAIR_ORIENTATION_MODES) {
      const pools = fromRegistry.get(entry.pairKey) ?? new Set<string>();
      pools.add(entry.poolAddress);
      fromRegistry.set(entry.pairKey, pools);
    }
    const fromManifest = new Map<string, Set<string>>(
      manifest.pairs.map((pair) => [unorderedPairKey(pair.mintA, pair.mintB), new Set(pair.pools)]),
    );
    expect([...fromManifest.keys()].sort()).toEqual([...fromRegistry.keys()].sort());
    for (const [key, pools] of fromRegistry) {
      expect([...(fromManifest.get(key) ?? [])].sort()).toEqual([...pools].sort());
    }
    expect(fromManifest.size).toBe(manifest.pairs.length);
  });
});

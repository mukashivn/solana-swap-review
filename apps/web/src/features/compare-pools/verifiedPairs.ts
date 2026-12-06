import manifest from '../../../../../shared/verified-pairs.json';

/** Build-time evidence list shared with the Worker (parity-tested). Not a live availability check. */
const PAIRS = new Set(manifest.pairs.map((pair) => [pair.mintA, pair.mintB].sort().join('|')));

export function hasVerifiedPools(sellMint: string, buyMint: string): boolean {
  return PAIRS.has([sellMint, buyMint].sort().join('|'));
}

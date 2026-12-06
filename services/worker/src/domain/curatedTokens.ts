import manifest from '../../../../shared/curated-tokens.json';

// Exact-mint curated list shared with the web build so the two cannot drift (provenance: notes/token-provenance.md).
const CURATED = new Set(manifest.tokens.map((token) => token.mint));

export const isCuratedMint = (mint: string): boolean => CURATED.has(mint);

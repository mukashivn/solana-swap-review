import curated from '../../../../../../shared/curated-tokens.json';
import { shortenAddress } from './address';

// Curated Solana mainnet display metadata only (full-mint exact match, shared with the Worker); never used
// for pricing or pair matching. Provenance: specs/005-pool-coverage-token-labels/notes/token-provenance.md.
const symbols = new Map<string, string>(curated.tokens.map((token) => [token.mint, token.symbol]));

/** Provider-supplied display text for one exact mint. Unverified; never used for matching or analysis. */
export type ProviderLabel = { symbol: string | null; name: string | null };
export type ProviderLabels = ReadonlyMap<string, ProviderLabel>;
export const NO_LABELS: ProviderLabels = new Map();

export type TokenDisplay =
  | { kind: 'curated'; text: string }
  | { kind: 'provider'; text: string; title: string }
  | { kind: 'unknown'; text: string };

export const tokenSymbol = (mint: string) => symbols.get(mint);
export const isCuratedToken = (mint: string) => symbols.has(mint);

/** Curated wins, then a provider label (always paired with the shortened mint), then an unknown marker. */
export function describeToken(mint: string, labels: ProviderLabels = NO_LABELS): TokenDisplay {
  const curatedSymbol = symbols.get(mint);
  if (curatedSymbol) return { kind: 'curated', text: curatedSymbol };
  const label = labels.get(mint);
  const shown = label?.symbol ?? label?.name;
  if (shown) {
    return {
      kind: 'provider',
      text: `${shown} · ${shortenAddress(mint)}`,
      title: `Provider-supplied name, not verified${label?.symbol && label.name ? `: ${label.name}` : ''}`,
    };
  }
  return { kind: 'unknown', text: `Unknown token · ${shortenAddress(mint)}` };
}

export const tokenLabel = (mint: string, labels: ProviderLabels = NO_LABELS) => describeToken(mint, labels).text;

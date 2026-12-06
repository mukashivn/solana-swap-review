import { shortenAddress } from '../wallet-review/utils/address';
import { describeToken, NO_LABELS, tokenSymbol, type ProviderLabels } from '../wallet-review/utils/tokenMetadata';

export type TokenOption = {
  mint: string;
  label: string | null;
  source: 'preset' | 'pasted';
};

export const PRESET_TOKENS: readonly TokenOption[] = [
  { mint: 'So11111111111111111111111111111111111111112', label: 'SOL', source: 'preset' },
  { mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', label: 'USDC', source: 'preset' },
  { mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', label: 'USDT', source: 'preset' },
  { mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', label: 'JUP', source: 'preset' },
  { mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', label: 'BONK', source: 'preset' },
  { mint: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R', label: 'RAY', source: 'preset' },
];

const presetByMint = new Map(PRESET_TOKENS.map((item) => [item.mint, item]));

export function toTokenOption(mint: string): TokenOption {
  const preset = presetByMint.get(mint);
  if (preset) return preset;
  return { mint, label: tokenSymbol(mint) ?? null, source: 'pasted' };
}

/**
 * Curated/preset symbol, else a provider label (already paired with the shortened mint), else an unknown marker.
 * Display only: the mint stays the identity.
 */
export function formatTokenOption(option: TokenOption, labels: ProviderLabels = NO_LABELS): string {
  if (option.label) return `${option.label} · ${shortenAddress(option.mint)}`;
  return describeToken(option.mint, labels).text;
}

/** Short name for a unit line: curated symbol, then provider symbol/name, then the shortened mint. */
export function tokenShortName(mint: string, labels: ProviderLabels = NO_LABELS): string {
  const label = labels.get(mint);
  return tokenSymbol(mint) ?? label?.symbol ?? label?.name ?? shortenAddress(mint);
}

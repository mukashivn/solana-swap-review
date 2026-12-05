import bs58 from 'bs58';

export function isSolanaAddress(value: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value) && bs58.decodeUnsafe(value)?.length === 32;
}

export function shortenAddress(value: string): string {
  return value.length > 11 ? `${value.slice(0, 4)}...${value.slice(-4)}` : value;
}

export function getExampleWallet(value: string | undefined): string | undefined {
  const candidate = value?.trim();
  return candidate && isSolanaAddress(candidate) ? candidate : undefined;
}

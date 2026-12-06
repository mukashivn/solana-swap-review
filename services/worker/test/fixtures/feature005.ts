/** Test-only fixtures for feature 005. Never import from hosted code. */
import bs58 from 'bs58';

export const key = (seed: number) => bs58.encode(new Uint8Array(32).fill(seed));

export const WSOL = 'So11111111111111111111111111111111111111112';
export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
export const ORCA_SOL_USDC = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
export const RAY_CLMM_SOL_USDC = '3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv';
export const RAY_AMM_SOL_USDC = '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2';
/** Unverified Meteora-style pool that currently precedes Raydium AMM in provider order. */
export const METEORA_UNVERIFIED = key(60);

/** Fixed clock: last closed minute is FIXED_END_SEC. */
export const FIXED_NOW_MS = Date.parse('2026-12-05T09:28:17.000Z');
export const FIXED_END_SEC = Math.floor(FIXED_NOW_MS / 60_000) * 60;

export type DiscoverySpec = {
  pool: string;
  base?: string;
  quote?: string;
  dexName?: string;
  /** Provider decimal string, or null to omit the attribute. Default omitted. */
  reserve?: string | null;
  volume24h?: string | null;
};

/** Builds a CoinGecko-shaped pool-search page with `included` token and dex resources. */
export function discoveryPage(specs: readonly DiscoverySpec[]) {
  const tokens = new Map<string, string>();
  const dexes = new Map<string, string>();
  const data = specs.map((entry) => {
    const baseMint = entry.base ?? WSOL;
    const quoteMint = entry.quote ?? USDC;
    const baseId = `t_${baseMint}`;
    const quoteId = `t_${quoteMint}`;
    tokens.set(baseId, baseMint);
    tokens.set(quoteId, quoteMint);
    const dexName = entry.dexName ?? 'Orca';
    const dexId = `d_${dexName}`;
    dexes.set(dexId, dexName);
    return {
      type: 'pool',
      attributes: {
        address: entry.pool,
        ...(entry.reserve != null ? { reserve_in_usd: entry.reserve } : {}),
        ...(entry.volume24h != null ? { volume_usd: { h24: entry.volume24h } } : {}),
      },
      relationships: {
        base_token: { data: { type: 'token', id: baseId } },
        quote_token: { data: { type: 'token', id: quoteId } },
        dex: { data: { type: 'dex', id: dexId } },
      },
    };
  });
  return {
    data,
    included: [
      ...[...tokens.entries()].map(([id, address]) => ({ type: 'token', id, attributes: { address } })),
      ...[...dexes.entries()].map(([id, name]) => ({ type: 'dex', id, attributes: { name } })),
    ],
  };
}

/** SOL/USDC page where an unverified Meteora pool precedes Raydium AMM (the live regression). */
export function solUsdcMeteoraAheadPage() {
  return discoveryPage([
    { pool: ORCA_SOL_USDC, dexName: 'Orca', reserve: '9000000', volume24h: '50000000' },
    { pool: RAY_CLMM_SOL_USDC, dexName: 'Raydium (CLMM)', reserve: '8000000', volume24h: '40000000' },
    { pool: METEORA_UNVERIFIED, dexName: 'Meteora', reserve: '7000000', volume24h: '30000000' },
    { pool: RAY_AMM_SOL_USDC, dexName: 'Raydium', reserve: '6000000', volume24h: '20000000' },
  ]);
}

/** OHLCV page with `count` closed one-minute candles ending at `endSec`, all at `closePrice`. */
export function candlesPayload(base: string, quote: string, endSec: number, count: number, closePrice: number) {
  const ohlcv_list = Array.from({ length: count }, (_, idx) => {
    const openSec = endSec - (idx + 1) * 60;
    return [openSec, closePrice, closePrice, closePrice, closePrice, 100];
  });
  return { meta: { base: { address: base }, quote: { address: quote } }, data: { attributes: { ohlcv_list } } };
}

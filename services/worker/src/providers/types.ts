export type OhlcvLimit = 12 | 17 | 62;

export interface MarketDataProvider {
  walletTrades(walletAddress: string, cursor: string | undefined, signal: AbortSignal): Promise<unknown>;
  poolOhlcv(poolAddress: string, beforeTimestamp: number, signal: AbortSignal, token?: string, limit?: OhlcvLimit): Promise<unknown>;
}

/** Transient pool evidence; never includes a wallet identity or transaction identifier. */
export type PoolSwapSample = {
  timestampMs: number;
  fromMint: string;
  toMint: string;
  fromAmount: string;
  toAmount: string;
  anomalous: boolean;
};

export interface PoolTradesProvider {
  poolTrades(poolAddress: string, signal: AbortSignal): Promise<readonly PoolSwapSample[]>;
}

export interface PoolComparisonProvider extends MarketDataProvider, Partial<PoolTradesProvider> {
  tokenPools(baseMint: string, signal: AbortSignal): Promise<unknown>;
}

export interface TokenMetadataProvider {
  /** One batched lookup of 1..30 distinct valid Solana mints. */
  tokenMetadata(mints: readonly string[], signal: AbortSignal): Promise<unknown>;
}

export class UpstreamTimeoutError extends Error {
  override name = 'UpstreamTimeoutError';
  constructor() { super('Upstream request timed out.'); }
}

export class UpstreamThrottledError extends Error {
  override name = 'UpstreamThrottledError';
  constructor(readonly retryAfterSeconds?: number, readonly retryAfterDateSeconds?: number) {
    super('Upstream request was throttled.');
  }
}

export class UpstreamAuthError extends Error {
  override name = 'UpstreamAuthError';
  constructor() { super('Upstream authorization failed.'); }
}

export class UpstreamSchemaError extends Error {
  override name = 'UpstreamSchemaError';
  constructor() { super('Upstream data is invalid.'); }
}

export class UpstreamUnavailableError extends Error {
  override name = 'UpstreamUnavailableError';
  constructor() { super('Upstream data is unavailable.'); }
}

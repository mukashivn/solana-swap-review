export interface MarketDataProvider {
  walletTrades(walletAddress: string, cursor: string | undefined, signal: AbortSignal): Promise<unknown>;
  poolOhlcv(poolAddress: string, beforeTimestamp: number, signal: AbortSignal, token?: string): Promise<unknown>;
}

export interface PoolComparisonProvider extends MarketDataProvider {
  tokenPools(baseMint: string, signal: AbortSignal): Promise<unknown>;
}

export class UpstreamTimeoutError extends Error {
  override name = 'UpstreamTimeoutError';
  constructor() { super('Upstream request timed out.'); }
}

export class UpstreamThrottledError extends Error {
  override name = 'UpstreamThrottledError';
  constructor(readonly retryAfterSeconds?: number) { super('Upstream request was throttled.'); }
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

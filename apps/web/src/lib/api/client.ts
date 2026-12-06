import { ApiError, isErrorEnvelope, parseRetryAfter } from './errors';
import type { components, operations } from './schema';

type Operation<Key extends keyof operations> = operations[Key];
type RequestBody<Key extends 'listWalletTrades' | 'analyzePoolTrade' | 'comparePools' | 'comparePairPools' | 'getTokenMetadata'> =
  Operation<Key>['requestBody']['content']['application/json'];
type ResponseBody<Key extends 'getHealth' | 'listWalletTrades' | 'analyzePoolTrade' | 'comparePools' | 'comparePairPools' | 'getTokenMetadata'> =
  Operation<Key>['responses'][200]['content']['application/json'];

export type WalletRequest = RequestBody<'listWalletTrades'>;
export type AnalysisRequest = RequestBody<'analyzePoolTrade'>;
export type PoolComparisonRequest = RequestBody<'comparePools'>;
export type PairComparisonRequest = RequestBody<'comparePairPools'>;
export type TokenMetadataRequest = RequestBody<'getTokenMetadata'>;
export type TokenMetadataResponse = ResponseBody<'getTokenMetadata'>;
export type Health = ResponseBody<'getHealth'>;
export type WalletTrades = ResponseBody<'listWalletTrades'>;
export type TradeAnalysis = ResponseBody<'analyzePoolTrade'>;
export type PoolComparison = ResponseBody<'comparePools'>;
export type AvailablePoolComparisonV2 = components['schemas']['AvailablePoolComparisonV2'];
export type PoolComparisonV2 = {
  trade: components['schemas']['PoolTrade'];
  comparison: AvailablePoolComparisonV2 | components['schemas']['UnavailablePoolComparison'];
};
export type PairComparisonResult = ResponseBody<'comparePairPools'>;

const SAFETY_TIMEOUT_MS = 10_000;
const COMPARISON_SAFETY_TIMEOUT_MS = 12_000;
type Endpoint = '/health' | '/wallet-trades' | '/trade-analysis' | '/pool-comparison' | '/pair-pool-comparison' | '/token-metadata';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isAddress = (value: unknown): value is string => typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
const isDex = (value: unknown) => value === null || (typeof value === 'string' && value.length <= 100);
const isDecimal = (value: unknown): value is string => typeof value === 'string' && value.length <= 80 && /^-?\d+(?:\.\d+)?$/.test(value);
const isPrice = (value: unknown) => isDecimal(value) && Number(value) > 0;
const isUtcTime = (value: unknown) => typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value) && Number.isFinite(Date.parse(value));
const isTokenAmount = (value: unknown) => isRecord(value) && isAddress(value.mint) && isDecimal(value.amount);
const isComparedPool = (value: unknown) => isRecord(value) && isAddress(value.poolAddress) && isDex(value.dex) && isPrice(value.close);
const isIntInRange = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;

function isPoolComparisonV2(value: unknown, expectedTradeId: string): value is PoolComparisonV2 {
  if (!isRecord(value) || !isRecord(value.trade) || !isRecord(value.comparison)) return false;
  const { trade, comparison } = value;
  if (trade.id !== expectedTradeId || typeof trade.signature !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(trade.signature)
    || !isUtcTime(trade.occurredAt) || !(trade.poolAddress === null || isAddress(trade.poolAddress)) || !isDex(trade.dex)
    || !isTokenAmount(trade.tokenIn) || !isTokenAmount(trade.tokenOut)
    || !(trade.reportedVolumeUsd === null || isDecimal(trade.reportedVolumeUsd))) return false;

  if (comparison.status === 'unavailable') {
    return comparison.reason === 'PRIMARY_UNAVAILABLE' || comparison.reason === 'NO_PEER_POOL'
      || comparison.reason === 'NO_ALIGNED_PEER_CANDLE' || comparison.reason === 'PEER_DATA_UNAVAILABLE';
  }
  return comparison.status === 'available' && comparison.methodology === 'same_pair_prior_close_v2'
    && (comparison.direction === 'buy_base' || comparison.direction === 'sell_base')
    && isAddress(comparison.baseMint) && isAddress(comparison.quoteMint) && isUtcTime(comparison.referenceAt)
    && isPrice(comparison.executedPrice) && isComparedPool(comparison.actualPool) && isComparedPool(comparison.peerPool)
    && isDecimal(comparison.gapVsActualBps) && isDecimal(comparison.gapVsPeerBps) && isDecimal(comparison.poolCloseDiffBps)
    && isIntInRange(comparison.candidatesConsidered, 1, 3)
    && isIntInRange(comparison.candidatesQualified, 1, 3)
    && isIntInRange(comparison.alternativesFailed, 0, 2)
    && (comparison.alternativeOutcome === 'best' || comparison.alternativeOutcome === 'only' || comparison.alternativeOutcome === 'tie')
    && isIntInRange(comparison.alternativesTiedAtBest, 1, 3)
    && (comparison.actualVsAlternative === 'more_favorable' || comparison.actualVsAlternative === 'equal' || comparison.actualVsAlternative === 'less_favorable');
}

function isPairComparisonPool(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return isAddress(value.poolAddress)
    && isDex(value.dex)
    && isIntInRange(value.selectionOrder, 1, 3)
    && (value.status === 'compared' || value.status === 'failed' || value.status === 'skipped' || value.status === 'no_data')
    && (value.failureReason === null || value.failureReason === 'UPSTREAM_ERROR' || value.failureReason === 'ORIENTATION_UNVERIFIED' || value.failureReason === 'DEADLINE')
    && isIntInRange(value.minutesWithData, 0, 60)
    && isIntInRange(value.minutesLed, 0, 60)
    && (value.rank === null || isIntInRange(value.rank, 1, 3))
    && (value.directionSource === undefined || value.directionSource === 'recorded' || value.directionSource === 'recent_swaps');
}

const NOT_COMPARED_REASONS: ReadonlySet<unknown> = new Set<PairComparisonResult['notCompared'][number]['reason']>([
  'ORIENTATION_UNVERIFIED', 'SELECTION_CAP', 'NO_RECENT_SWAPS', 'NEAR_PARITY', 'SWAPS_DISAGREE',
  'SWAP_PAIR_MISMATCH', 'RUNTIME_SELECTION_CAP', 'CHECK_SKIPPED', 'CHECK_UNAVAILABLE',
]);

function isNotComparedPool(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return isAddress(value.poolAddress)
    && isDex(value.dex)
    && NOT_COMPARED_REASONS.has(value.reason);
}

function isDiscoveryScope(value: unknown): boolean {
  if (!isRecord(value) || !Array.isArray(value.sides)) return false;
  return value.sides.length >= 1 && value.sides.length <= 2
    && value.sides.every((side) => isRecord(side)
      && (side.side === 'sell' || side.side === 'buy')
      && (side.status === 'success' || side.status === 'unavailable')
      && isIntInRange(side.rowsSearched, 0, 20))
    && isIntInRange(value.uniqueMatches, 0, 40);
}

function isLatestSharedMinute(value: unknown): boolean {
  if (value === null) return true;
  if (!isRecord(value) || !isUtcTime(value.closedAt) || !Array.isArray(value.pools)) return false;
  return value.pools.length >= 2 && value.pools.length <= 3
    && value.pools.every((pool) => isRecord(pool) && isAddress(pool.poolAddress) && isDecimal(pool.close)
      && isDecimal(pool.gapFromHighest) && typeof pool.isHighest === 'boolean');
}

function isSinglePoolClose(value: unknown): boolean {
  if (value === null) return true;
  return isRecord(value) && isAddress(value.poolAddress) && isUtcTime(value.closedAt) && isDecimal(value.close);
}

function isPairComparisonResult(value: unknown, expected: PairComparisonRequest): value is PairComparisonResult {
  if (!isRecord(value)) return false;
  const statusValid = value.status === 'available' || value.status === 'partial' || value.status === 'insufficient_data';
  const reasonValid = value.insufficientReason === null || value.insufficientReason === 'NO_POOLS' || value.insufficientReason === 'NO_VERIFIED_POOLS'
    || value.insufficientReason === 'NO_USABLE_POOLS' || value.insufficientReason === 'SINGLE_POOL'
    || value.insufficientReason === 'LOW_COMMON_MINUTES';
  return statusValid
    && value.methodology === 'pair_minute_lead_v1'
    && value.sellMint === expected.sellMint
    && value.buyMint === expected.buyMint
    && value.priceUnit === 'buy_per_sell'
    && isUtcTime(value.windowStart)
    && isUtcTime(value.windowEnd)
    && value.requestedMinutes === expected.windowMinutes
    && isIntInRange(value.commonMinutes, 0, 60)
    && isIntInRange(value.tieMinutes, 0, 60)
    && (value.minimumCommonMinutes === 8 || value.minimumCommonMinutes === 30)
    && isIntInRange(value.poolsChecked, 0, 3)
    && isIntInRange(value.poolsCompared, 0, 3)
    && isIntInRange(value.poolsFailed, 0, 3)
    && typeof value.ranked === 'boolean'
    && reasonValid
    && Array.isArray(value.pools)
    && value.pools.length <= 3
    && value.pools.every(isPairComparisonPool)
    && Array.isArray(value.notCompared)
    && value.notCompared.length <= 40
    && value.notCompared.every(isNotComparedPool)
    && isDiscoveryScope(value.discovery)
    && isLatestSharedMinute(value.latestSharedMinute)
    && isSinglePoolClose(value.singlePoolClose);
}

function isTokenMetadataResponse(value: unknown): value is TokenMetadataResponse {
  return isRecord(value) && Array.isArray(value.labels) && value.labels.length <= 30;
}

async function requestJson<T>(
  path: Endpoint,
  body?: WalletRequest | PoolComparisonRequest | PairComparisonRequest | TokenMetadataRequest,
  signal?: AbortSignal,
  validate?: (value: unknown) => value is T,
): Promise<T> {
  signal?.throwIfAborted();
  const request = new AbortController();
  const relayAbort = () => request.abort(signal?.reason);
  signal?.addEventListener('abort', relayAbort, { once: true });
  const isComparisonRoute = path === '/pool-comparison' || path === '/pair-pool-comparison';
  const timer = setTimeout(() => {
    request.abort(new ApiError('CLIENT_TIMEOUT', 'The request timed out. Please try again.'));
  }, isComparisonRoute ? COMPARISON_SAFETY_TIMEOUT_MS : SAFETY_TIMEOUT_MS);

  try {
    const response = await fetch(`/api/v1${path}`, {
      method: body ? 'POST' : 'GET',
      headers: body ? { Accept: 'application/json', 'Content-Type': 'application/json' } : { Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      mode: 'same-origin',
      redirect: 'error',
      signal: request.signal,
    });
    request.signal.throwIfAborted();
    const retryAfterSeconds = response.ok ? undefined : parseRetryAfter(response.headers.get('Retry-After'));
    const data: unknown = await response.json().catch(() => undefined);
    request.signal.throwIfAborted();

    if (response.ok && data !== undefined && (!validate || validate(data))) return data as T;
    if (!response.ok && isErrorEnvelope(data)) {
      const { code, message, requestId } = data.error;
      throw new ApiError(code, message, { status: response.status, requestId, retryAfterSeconds });
    }
    throw new ApiError('INVALID_RESPONSE', 'The service returned an unexpected response.', {
      status: response.status, retryAfterSeconds,
    });
  } catch (error) {
    // Preserve the first abort reason, whether caller cancellation or timeout.
    request.signal.throwIfAborted();
    if (error instanceof ApiError) throw error;
    throw new ApiError('NETWORK_ERROR', 'Could not reach the service. Please try again.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', relayAbort);
  }
}

export function getHealth(signal?: AbortSignal): Promise<Health> {
  return requestJson('/health', undefined, signal);
}

export function listWalletTrades(request: WalletRequest, signal?: AbortSignal): Promise<WalletTrades> {
  return requestJson('/wallet-trades', request, signal);
}

export function analyzePoolTrade(request: AnalysisRequest, signal?: AbortSignal): Promise<TradeAnalysis> {
  return requestJson('/trade-analysis', request, signal);
}

export function comparePools({ walletAddress, tradeId }: PoolComparisonRequest, signal?: AbortSignal): Promise<PoolComparisonV2> {
  return requestJson('/pool-comparison', { walletAddress, tradeId, comparisonVersion: 2 }, signal,
    (data): data is PoolComparisonV2 => isPoolComparisonV2(data, tradeId));
}

export function comparePairPools(
  { sellMint, buyMint, windowMinutes }: PairComparisonRequest,
  signal?: AbortSignal,
): Promise<PairComparisonResult> {
  const payload: PairComparisonRequest = { sellMint, buyMint, windowMinutes };
  return requestJson('/pair-pool-comparison', payload, signal,
    (data): data is PairComparisonResult => isPairComparisonResult(data, payload));
}

/** Display-only labels for one opaque single-use reference. The caller treats any failure as "no labels". */
export function getTokenMetadata(request: TokenMetadataRequest, signal?: AbortSignal): Promise<TokenMetadataResponse> {
  return requestJson('/token-metadata', { snapshotRef: request.snapshotRef }, signal, isTokenMetadataResponse);
}

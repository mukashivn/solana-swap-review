import { ApiError, isErrorEnvelope, parseRetryAfter } from './errors';
import type { operations } from './schema';

type Operation<Key extends keyof operations> = operations[Key];
type RequestBody<Key extends 'listWalletTrades' | 'analyzePoolTrade' | 'comparePools'> =
  Operation<Key>['requestBody']['content']['application/json'];
type ResponseBody<Key extends keyof operations> =
  Operation<Key>['responses'][200]['content']['application/json'];

export type WalletRequest = RequestBody<'listWalletTrades'>;
export type AnalysisRequest = RequestBody<'analyzePoolTrade'>;
export type PoolComparisonRequest = RequestBody<'comparePools'>;
export type Health = ResponseBody<'getHealth'>;
export type WalletTrades = ResponseBody<'listWalletTrades'>;
export type TradeAnalysis = ResponseBody<'analyzePoolTrade'>;
export type PoolComparison = ResponseBody<'comparePools'>;

const SAFETY_TIMEOUT_MS = 10_000;
const COMPARISON_SAFETY_TIMEOUT_MS = 12_000;
type Endpoint = '/health' | '/wallet-trades' | '/trade-analysis' | '/pool-comparison';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isAddress = (value: unknown) => typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
const isDex = (value: unknown) => value === null || (typeof value === 'string' && value.length <= 100);
const isDecimal = (value: unknown): value is string => typeof value === 'string' && value.length <= 80 && /^-?\d+(?:\.\d+)?$/.test(value);
const isPrice = (value: unknown) => isDecimal(value) && Number(value) > 0;
const isUtcTime = (value: unknown) => typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value) && Number.isFinite(Date.parse(value));
const isTokenAmount = (value: unknown) => isRecord(value) && isAddress(value.mint) && isDecimal(value.amount);
const isComparedPool = (value: unknown) => isRecord(value) && isAddress(value.poolAddress) && isDex(value.dex) && isPrice(value.close);

function isPoolComparison(value: unknown, expectedTradeId: string): value is PoolComparison {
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
  return comparison.status === 'available' && comparison.methodology === 'same_pair_prior_close_v1'
    && (comparison.direction === 'buy_base' || comparison.direction === 'sell_base')
    && isAddress(comparison.baseMint) && isAddress(comparison.quoteMint) && isUtcTime(comparison.referenceAt)
    && isPrice(comparison.executedPrice) && isComparedPool(comparison.actualPool) && isComparedPool(comparison.peerPool)
    && isDecimal(comparison.gapVsActualBps) && isDecimal(comparison.gapVsPeerBps) && isDecimal(comparison.poolCloseDiffBps);
}

async function requestJson<T>(path: Endpoint, body?: WalletRequest | AnalysisRequest, signal?: AbortSignal,
  validate?: (value: unknown) => value is T): Promise<T> {
  signal?.throwIfAborted();
  const request = new AbortController();
  const relayAbort = () => request.abort(signal?.reason);
  signal?.addEventListener('abort', relayAbort, { once: true });
  const timer = setTimeout(() => {
    request.abort(new ApiError('CLIENT_TIMEOUT', 'The request timed out. Please try again.'));
  }, path === '/pool-comparison' ? COMPARISON_SAFETY_TIMEOUT_MS : SAFETY_TIMEOUT_MS);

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

export function comparePools({ walletAddress, tradeId }: PoolComparisonRequest, signal?: AbortSignal): Promise<PoolComparison> {
  return requestJson('/pool-comparison', { walletAddress, tradeId }, signal,
    (data): data is PoolComparison => isPoolComparison(data, tradeId));
}

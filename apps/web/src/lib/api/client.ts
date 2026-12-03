import { ApiError, isErrorEnvelope, parseRetryAfter } from './errors';
import type { operations } from './schema';

type Operation<Key extends keyof operations> = operations[Key];
type RequestBody<Key extends 'listWalletTrades' | 'analyzePoolTrade'> =
  Operation<Key>['requestBody']['content']['application/json'];
type ResponseBody<Key extends keyof operations> =
  Operation<Key>['responses'][200]['content']['application/json'];

export type WalletRequest = RequestBody<'listWalletTrades'>;
export type AnalysisRequest = RequestBody<'analyzePoolTrade'>;
export type WalletTrades = ResponseBody<'listWalletTrades'>;
export type TradeAnalysis = ResponseBody<'analyzePoolTrade'>;

const SAFETY_TIMEOUT_MS = 10_000;
type Endpoint = '/health' | '/wallet-trades' | '/trade-analysis';

async function requestJson<T>(path: Endpoint, body?: WalletRequest | AnalysisRequest, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const request = new AbortController();
  const relayAbort = () => request.abort(signal?.reason);
  signal?.addEventListener('abort', relayAbort, { once: true });
  const timer = setTimeout(() => {
    request.abort(new ApiError('CLIENT_TIMEOUT', 'The request timed out. Please try again.'));
  }, SAFETY_TIMEOUT_MS);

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

    if (response.ok && data !== undefined) return data as T;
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

export function getHealth(signal?: AbortSignal): Promise<ResponseBody<'getHealth'>> {
  return requestJson('/health', undefined, signal);
}

export function listWalletTrades(request: WalletRequest, signal?: AbortSignal): Promise<WalletTrades> {
  return requestJson('/wallet-trades', request, signal);
}

export function analyzePoolTrade(request: AnalysisRequest, signal?: AbortSignal): Promise<TradeAnalysis> {
  return requestJson('/trade-analysis', request, signal);
}

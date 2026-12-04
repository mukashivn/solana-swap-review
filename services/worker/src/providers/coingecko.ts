import { isAddress } from '../domain/base58';
import {
  type PoolComparisonProvider,
  UpstreamAuthError,
  UpstreamSchemaError,
  UpstreamThrottledError,
  UpstreamTimeoutError,
  UpstreamUnavailableError,
} from './types';

const SOLANA_API = 'https://pro-api.coingecko.com/api/v3/onchain/networks/solana';
const CALL_TIMEOUT_MS = 3_000;

function retryAfterSeconds(header: string | null): number | undefined {
  if (!header || !/^\d+$/.test(header)) return undefined;
  const seconds = Number(header);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : undefined;
}

export function createCoinGeckoProvider(apiKey: string, fetchImpl: typeof fetch = fetch): PoolComparisonProvider {
  async function get(url: URL, handlerSignal: AbortSignal): Promise<unknown> {
    if (handlerSignal.aborted) throw new UpstreamTimeoutError();
    const controller = new AbortController();
    const abort = () => controller.abort();
    handlerSignal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, CALL_TIMEOUT_MS);
    try {
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: 'GET',
          headers: { accept: 'application/json', 'x-cg-pro-api-key': apiKey },
          // workerd rejects redirect: 'error'. Never follow; any redirect is treated as unavailable below.
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch {
        if (controller.signal.aborted) throw new UpstreamTimeoutError();
        throw new UpstreamUnavailableError();
      }

      if ((response.type as string) === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
        void response.body?.cancel().catch(() => {});
        throw new UpstreamUnavailableError();
      }
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        if (controller.signal.aborted) throw new UpstreamTimeoutError();
        if (response.status === 401 || response.status === 403) throw new UpstreamAuthError();
        if (response.status === 429) throw new UpstreamThrottledError(retryAfterSeconds(response.headers.get('Retry-After')));
        throw new UpstreamUnavailableError();
      }
      try {
        const result: unknown = await response.json();
        if (!controller.signal.aborted) return result;
      } catch (error) {
        if (!controller.signal.aborted) {
          if (error instanceof SyntaxError) throw new UpstreamSchemaError();
          throw new UpstreamUnavailableError();
        }
      }
      throw new UpstreamTimeoutError();
    } finally {
      clearTimeout(timer);
      handlerSignal.removeEventListener('abort', abort);
    }
  }

  return {
    async walletTrades(walletAddress, cursor, signal) {
      if (!isAddress(walletAddress)) throw new UpstreamSchemaError();
      const url = new URL(`${SOLANA_API}/wallets/${walletAddress}/trades`);
      url.searchParams.set('per_page', '50');
      url.searchParams.set('include_anomalous', 'false');
      if (cursor) url.searchParams.set('cursor', cursor);
      return get(url, signal);
    },
    async tokenPools(baseMint, signal) {
      if (!isAddress(baseMint)) throw new UpstreamSchemaError();
      const url = new URL(`${SOLANA_API}/tokens/${baseMint}/pools`);
      url.searchParams.set('page', '1');
      url.searchParams.set('include', 'base_token,quote_token,dex');
      return get(url, signal);
    },
    async poolOhlcv(poolAddress, beforeTimestamp, signal, token) {
      if (!isAddress(poolAddress) || !Number.isSafeInteger(beforeTimestamp) ||
          (token !== undefined && !isAddress(token))) throw new UpstreamSchemaError();
      const url = new URL(`${SOLANA_API}/pools/${poolAddress}/ohlcv/minute`);
      url.search = new URLSearchParams({
        aggregate: '1', limit: '12', currency: 'token', token: token ?? 'base', include_empty_intervals: 'false',
        before_timestamp: String(beforeTimestamp),
      }).toString();
      return get(url, signal);
    },
  };
}

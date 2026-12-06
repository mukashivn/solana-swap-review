import { z } from 'zod';
import { isAddress } from '../domain/base58';
import { parseDecimal } from '../domain/decimal';
import {
  type PoolComparisonProvider,
  type PoolTradesProvider,
  type TokenMetadataProvider,
  UpstreamAuthError,
  UpstreamSchemaError,
  UpstreamThrottledError,
  UpstreamTimeoutError,
  UpstreamUnavailableError,
} from './types';

const SOLANA_API = 'https://pro-api.coingecko.com/api/v3/onchain/networks/solana';
const CALL_TIMEOUT_MS = 3_000;
const POOL_TRADE_LIMIT = 20;
const poolTradesPage = z.object({ data: z.unknown() });
const poolTradeRows = z.array(z.object({ attributes: z.object({
  block_timestamp: z.iso.datetime({ offset: true }),
  from_token_address: z.custom<string>(isAddress),
  to_token_address: z.custom<string>(isAddress),
  from_token_amount: z.string().refine((value) => parseDecimal(value) !== null),
  to_token_amount: z.string().refine((value) => parseDecimal(value) !== null),
  is_anomalous: z.boolean(),
}) }));

function retryAfterSeconds(header: string | null): number | undefined {
  if (!header || !/^\d+$/.test(header)) return undefined;
  const seconds = Number(header);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : undefined;
}

// HTTP recipients accept the current date format and its two obsolete predecessors (RFC 9110).
const HTTP_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const HTTP_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const IMF_DATE = /^([A-Z][a-z]{2}), (\d{2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}:\d{2}:\d{2}) GMT$/;
const RFC850_DATE = /^([A-Z][a-z]+), (\d{2})-([A-Z][a-z]{2})-(\d{2}) (\d{2}:\d{2}:\d{2}) GMT$/;
const ASCTIME_DATE = /^([A-Z][a-z]{2}) ([A-Z][a-z]{2}) ( [1-9]|\d{2}) (\d{2}:\d{2}:\d{2}) (\d{4})$/;

function retryAfterDateSeconds(header: string | null): number | undefined {
  if (!header || header.length > 40) return undefined;
  const imf = IMF_DATE.exec(header);
  const rfc850 = imf ? null : RFC850_DATE.exec(header);
  const asctime = imf || rfc850 ? null : ASCTIME_DATE.exec(header);
  const parts = imf ?? rfc850 ?? (asctime && [asctime[0], asctime[1], asctime[3], asctime[2], asctime[5], asctime[4]]);
  if (!parts) return undefined;
  const [, weekday, day, month, wireYear, time] = parts;
  const monthIndex = HTTP_MONTHS.indexOf(month);
  if (monthIndex < 0) return undefined;
  const now = Date.now();
  let year = Number(wireYear);
  const fragment = `-${String(monthIndex + 1).padStart(2, '0')}-${day.trim().padStart(2, '0')}T${time}.000Z`;
  if (rfc850) {
    const limit = new Date(now);
    limit.setUTCFullYear(limit.getUTCFullYear() + 50);
    const [limitYear] = limit.toISOString().split('-');
    year += Math.floor(Number(limitYear) / 100) * 100;
    if (`${year}${fragment}` > limit.toISOString()) year -= 100;
  }
  const iso = `${String(year).padStart(4, '0')}${fragment}`;
  const millis = Date.parse(iso);
  if (!Number.isFinite(millis) || millis <= now) return undefined;
  const date = new Date(millis);
  const fullWeekday = HTTP_WEEKDAYS[date.getUTCDay()]!;
  if (date.toISOString() !== iso || (rfc850 ? fullWeekday : fullWeekday.slice(0, 3)) !== weekday) return undefined;
  return Math.ceil((millis - now) / 1_000);
}

export function createCoinGeckoProvider(apiKey: string, fetchImpl: typeof fetch = fetch): PoolComparisonProvider & TokenMetadataProvider & PoolTradesProvider {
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
        // Preserve an observed quota signal even when cancellation wins the request race.
        if (response.status === 429) {
          const retryAfter = response.headers.get('Retry-After');
          throw new UpstreamThrottledError(retryAfterSeconds(retryAfter), retryAfterDateSeconds(retryAfter));
        }
        if (controller.signal.aborted) throw new UpstreamTimeoutError();
        if (response.status === 401 || response.status === 403) throw new UpstreamAuthError();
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
    async poolTrades(poolAddress, signal) {
      if (!isAddress(poolAddress)) throw new UpstreamSchemaError();
      const url = new URL(`${SOLANA_API}/pools/${poolAddress}/trades`);
      url.searchParams.set('per_page', String(POOL_TRADE_LIMIT));
      const page = poolTradesPage.safeParse(await get(url, signal));
      if (!page.success || !Array.isArray(page.data.data) || page.data.data.length > POOL_TRADE_LIMIT) {
        throw new UpstreamSchemaError();
      }
      const rows = poolTradeRows.safeParse(page.data.data);
      if (!rows.success) throw new UpstreamSchemaError();
      return rows.data.map(({ attributes }) => ({
        timestampMs: Date.parse(attributes.block_timestamp),
        fromMint: attributes.from_token_address,
        toMint: attributes.to_token_address,
        fromAmount: attributes.from_token_amount,
        toAmount: attributes.to_token_amount,
        anomalous: attributes.is_anomalous,
      }));
    },
    async tokenMetadata(mints, signal) {
      if (mints.length < 1 || mints.length > 30 || new Set(mints).size !== mints.length || !mints.every(isAddress)) {
        throw new UpstreamSchemaError();
      }
      return get(new URL(`${SOLANA_API}/tokens/multi/${mints.join(',')}`), signal);
    },
    async poolOhlcv(poolAddress, beforeTimestamp, signal, token, limit = 12) {
      if (!isAddress(poolAddress) || !Number.isSafeInteger(beforeTimestamp) ||
          (token !== undefined && token !== 'base' && !isAddress(token)) ||
          (limit !== 12 && limit !== 17 && limit !== 62)) throw new UpstreamSchemaError();
      const url = new URL(`${SOLANA_API}/pools/${poolAddress}/ohlcv/minute`);
      url.search = new URLSearchParams({
        aggregate: '1', limit: String(limit), currency: 'token', token: token ?? 'base', include_empty_intervals: 'false',
        before_timestamp: String(beforeTimestamp),
      }).toString();
      return get(url, signal);
    },
  };
}

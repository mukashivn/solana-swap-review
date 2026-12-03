import bs58 from 'bs58';
import {
  type MarketDataProvider, UpstreamAuthError, UpstreamThrottledError, UpstreamTimeoutError, UpstreamUnavailableError,
} from '../../src/providers/types';

const key = (byte: number, size = 32) => bs58.encode(new Uint8Array(size).fill(byte));
export const SYNTHETIC_CLOCK_MS = Date.parse('2026-01-02T00:00:00.000Z');
export const SYNTHETIC_WALLETS = {
  active: key(1), empty: key(2), partial: key(3), malformed: key(4), capped: key(5), throttled: key(6), timeout: key(7), auth: key(8),
} as const;
export const SYNTHETIC_TRADE_IDS = {
  buyWorse: 'synthetic-buy-worse', sellWorse: 'synthetic-sell-worse', sellBetter: 'synthetic-sell-better',
  noPool: 'synthetic-no-pool', unsupportedPair: 'synthetic-unsupported-pair',
  noRecentCandle: 'synthetic-no-recent-candle', marketUnavailable: 'synthetic-market-unavailable',
} as const;
const base = key(11), quote = key(12), pool = key(13), unsupported = key(14), stale = key(15), unavailable = key(16);
const epoch = Date.parse('2026-01-01T12:00:00.000Z') / 1000;
const at = (sec: number) => new Date(sec * 1000).toISOString();

function row(id: string, age: number, options: { sell?: string; market?: string | null; signature?: string } = {}) {
  return { id, attributes: {
    tx_hash: options.signature ?? key(20 + age % 100, 64), block_timestamp: at(epoch + 95 - age),
    pool_address: options.market === undefined ? pool : options.market, pool_dex: 'Synthetic DEX',
    from_token_address: options.sell ? base : quote, to_token_address: options.sell ? quote : base,
    from_token_amount: options.sell ? '10' : '102', to_token_amount: options.sell ?? '10',
    kind: options.sell ? 'buy' : 'sell', volume_in_usd: '25.2',
  } };
}

const ids = SYNTHETIC_TRADE_IDS;
const signature = key(22, 64);
const active = [row(ids.buyWorse, 0, { signature }), row(ids.sellWorse, 1, { sell: '98', signature }),
  row(ids.sellBetter, 2, { sell: '101' }), row(ids.noPool, 3, { market: null }),
  row(ids.unsupportedPair, 4, { market: unsupported }), row(ids.noRecentCandle, 5, { market: stale }),
  row(ids.marketUnavailable, 6, { market: unavailable })];
const partialCursor = 'opaque+cursor/=?&';

export function createSyntheticProvider(): MarketDataProvider {
  return {
    async walletTrades(wallet, cursor, signal) {
      signal.throwIfAborted();
      switch (wallet) {
        case SYNTHETIC_WALLETS.active: return { data: active };
        case SYNTHETIC_WALLETS.partial:
          if (cursor === partialCursor) throw new UpstreamUnavailableError();
          return { data: active.slice(0, 2), meta: { next_cursor: partialCursor } };
        case SYNTHETIC_WALLETS.capped: return { data: Array.from({ length: 35 }, (_, i) => row(`synthetic-cap-${i}`, i)) };
        case SYNTHETIC_WALLETS.malformed: return { data: [{ id: 'invalid-row', attributes: {} }] };
        case SYNTHETIC_WALLETS.auth: throw new UpstreamAuthError();
        case SYNTHETIC_WALLETS.timeout: throw new UpstreamTimeoutError();
        case SYNTHETIC_WALLETS.throttled: throw new UpstreamThrottledError(21);
        default: return { data: [] };
      }
    },
    async poolOhlcv(poolAddress, _beforeTimestamp, signal) {
      signal.throwIfAborted();
      if (poolAddress === unavailable) throw new UpstreamUnavailableError();
      return {
        data: { attributes: { ohlcv_list: [[epoch + 60, 99, 99, 99, 99, 40], [poolAddress === stale ? epoch - 360 : epoch, 10, 10, 10, 10, 80]] } },
        meta: { base: { address: poolAddress === unsupported ? key(17) : base }, quote: { address: quote } },
      };
    },
  };
}

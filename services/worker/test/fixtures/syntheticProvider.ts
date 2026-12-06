import bs58 from 'bs58';
import {
  type PoolComparisonProvider, UpstreamAuthError, UpstreamThrottledError, UpstreamTimeoutError, UpstreamUnavailableError,
} from '../../src/providers/types';

const key = (byte: number, size = 32) => bs58.encode(new Uint8Array(size).fill(byte));
export const SYNTHETIC_CLOCK_MS = Date.parse('2026-01-02T00:00:00.000Z');
export const SYNTHETIC_WALLETS = {
  active: key(1), empty: key(2), partial: key(3), malformed: key(4), capped: key(5), throttled: key(6), timeout: key(7), auth: key(8),
  comparison: key(9),
} as const;
export const SYNTHETIC_TRADE_IDS = {
  buyWorse: 'synthetic-buy-worse', sellWorse: 'synthetic-sell-worse', sellBetter: 'synthetic-sell-better',
  noPool: 'synthetic-no-pool', unsupportedPair: 'synthetic-unsupported-pair',
  noRecentCandle: 'synthetic-no-recent-candle', marketUnavailable: 'synthetic-market-unavailable',
} as const;
const base = key(11), quote = key(12), pool = key(13), unsupported = key(14), stale = key(15), unavailable = key(16);
const epoch = Date.parse('2026-01-01T12:00:00.000Z') / 1000;
const at = (sec: number) => new Date(sec * 1000).toISOString();

export const SYNTHETIC_COMPARISON_TRADE_IDS = {
  reversed: 'synthetic-peer-reversed', noPeer: 'synthetic-peer-excluded', noAligned: 'synthetic-peer-misaligned',
  throttled: 'synthetic-peer-throttled', secondQualifies: 'synthetic-second-peer-qualifies', primaryUnavailable: 'synthetic-primary-unavailable',
} as const;

function row(id: string, age: number, options: { sell?: string; market?: string | null; signature?: string; baseMint?: string } = {}) {
  const baseMint = options.baseMint ?? base;
  return { id, attributes: {
    tx_hash: options.signature ?? key(20 + age % 100, 64), block_timestamp: at(epoch + 95 - age),
    pool_address: options.market === undefined ? pool : options.market, pool_dex: 'Synthetic DEX',
    from_token_address: options.sell ? baseMint : quote, to_token_address: options.sell ? quote : baseMint,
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

const comparisonIds = SYNTHETIC_COMPARISON_TRADE_IDS;
const reversedBase = key(70), secondQualifyingBase = key(74);
const comparisons = [
  { id: comparisonIds.reversed, baseMint: reversedBase, actualPool: key(80) },
  { id: comparisonIds.noPeer, baseMint: key(71), actualPool: key(81) },
  { id: comparisonIds.noAligned, baseMint: key(72), actualPool: key(82) },
  { id: comparisonIds.throttled, baseMint: key(73), actualPool: key(83) },
  { id: comparisonIds.secondQualifies, baseMint: secondQualifyingBase, actualPool: key(84) },
  { id: comparisonIds.primaryUnavailable, baseMint: key(75), actualPool: null },
] as const;
const comparisonRows = comparisons.map(({ id, actualPool, baseMint }, index) => row(id, index, { market: actualPool, baseMint }));
const normalPeer = key(90), reversedPeer = key(91), futurePeer = key(92), misalignedPeer = key(93), throttledPeer = key(94),
  firstFailingPeer = key(95), secondQualifyingPeer = key(96);
const rel = (id: string, type = 'token') => ({ data: { id, type } });
function poolResource(address: string, { reversed = false, created = epoch }: { reversed?: boolean; created?: number } = {}) {
  return { type: 'pool', attributes: { address, pool_created_at: at(created) }, relationships: {
    base_token: rel(reversed ? 'Q' : 'B'), quote_token: rel(reversed ? 'B' : 'Q'), dex: rel('synthetic-peer', 'dex'),
  } };
}
function candlePage(baseMint: string, quoteMint: string, close: number, start = epoch) {
  return { data: { attributes: { ohlcv_list: [[epoch + 60, 99, 99, 99, 99, 40], [start, close, close, close, close, 80]] } },
    meta: { base: { address: baseMint }, quote: { address: quoteMint } } };
}

export function createSyntheticProvider(): PoolComparisonProvider {
  return {
    async walletTrades(wallet, cursor, signal) {
      signal.throwIfAborted();
      switch (wallet) {
        case SYNTHETIC_WALLETS.active: return { data: active };
        case SYNTHETIC_WALLETS.comparison: return { data: comparisonRows };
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
    async tokenPools(baseMint, signal) {
      signal.throwIfAborted();
      const excluded = poolResource(futurePeer, { created: epoch + 1 });
      const scenario = comparisons.find(item => item.baseMint === baseMint);
      const data = baseMint === base ? [poolResource(pool), excluded, poolResource(normalPeer)]
        : scenario?.id === comparisonIds.reversed ? [poolResource(reversedPeer, { reversed: true })]
        : scenario?.id === comparisonIds.noPeer ? [poolResource(scenario.actualPool), excluded]
        : scenario?.id === comparisonIds.noAligned ? [poolResource(misalignedPeer)]
        : scenario?.id === comparisonIds.throttled ? [poolResource(throttledPeer), poolResource(misalignedPeer)]
        : scenario?.id === comparisonIds.secondQualifies ? [poolResource(firstFailingPeer), poolResource(secondQualifyingPeer)] : [];
      return { data, included: [
        { type: 'token', id: 'B', attributes: { address: baseMint } },
        { type: 'token', id: 'Q', attributes: { address: quote } },
        { type: 'dex', id: 'synthetic-peer', attributes: { name: 'Synthetic Peer DEX' } },
      ] };
    },
    async poolOhlcv(poolAddress, _beforeTimestamp, signal, token) {
      signal.throwIfAborted();
      if (poolAddress === unavailable || poolAddress === firstFailingPeer) throw new UpstreamUnavailableError();
      if (poolAddress === throttledPeer) throw new UpstreamThrottledError(21);
      if (poolAddress === normalPeer) return candlePage(base, quote, 9.8);
      if (poolAddress === reversedPeer) {
        return token === reversedBase ? candlePage(reversedBase, quote, 9.7) : candlePage(quote, reversedBase, 1 / 9.7);
      }
      if (poolAddress === misalignedPeer) return candlePage(token ?? base, quote, 10, epoch - 60);
      if (poolAddress === secondQualifyingPeer) return candlePage(secondQualifyingBase, quote, 9.6);
      const scenario = comparisons.find(item => item.actualPool === poolAddress);
      return candlePage(scenario?.baseMint ?? (poolAddress === unsupported ? key(17) : base), quote, 10, poolAddress === stale ? epoch - 360 : epoch);
    },
  };
}

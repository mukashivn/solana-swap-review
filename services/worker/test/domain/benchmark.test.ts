import bs58 from 'bs58';
import { describe, expect, it } from 'vitest';
import { computeBenchmark } from '../../src/domain/benchmark';
import type { PoolTrade } from '../../src/domain/normalize';

const address = (byte: number, size = 32) => bs58.encode(new Uint8Array(size).fill(byte));
const pool = address(1);
const base = address(2);
const quote = address(3);
const start = 1_700_000_040;
const at = (s: number) => new Date(s * 1000).toISOString();
const buy = { id: 'buy', signature: address(4, 64), occurredAt: at(start + 95), poolAddress: pool, dex: null, reportedVolumeUsd: null,
  tokenIn: { mint: quote, amount: '102' }, tokenOut: { mint: base, amount: '10' }, kind: 'sell' } satisfies PoolTrade & { kind: string };
const sell = (quoteAmount: string): PoolTrade => ({ ...buy, tokenIn: buy.tokenOut, tokenOut: { ...buy.tokenIn, amount: quoteAmount } });
const candle = (s: number, close = 10, volume = 50) => [s, close, close, close, close, volume];
const ohlcv = (tuples: unknown[], baseMint = base, quoteMint = quote) => ({
  data: { attributes: { ohlcv_list: tuples } }, meta: { base: { address: baseMint }, quote: { address: quoteMint } },
});

describe('prior-pool one-minute benchmark', () => {
  it.each([
    [buy, 'buy_base', '10.2', '200'], [sell('98'), 'sell_base', '9.8', '200'], [sell('101'), 'sell_base', '10.1', '-100'],
  ] as const)('uses mint direction rather than provider kind and calculates signed gap %#', (trade, direction, price, gap) => {
    expect(computeBenchmark(trade, ohlcv([candle(start)]), true)).toEqual({
      status: 'available', methodology: 'prior_pool_1m_close_v1', baseMint: base, quoteMint: quote, direction,
      executedPrice: price, referencePrice: '10', referenceAt: at(start + 60), referenceAgeSec: 35, gapBps: gap,
    });
  });

  it('preserves a nonzero gap below the old division precision in either direction', () => {
    const amount = `1.${'0'.repeat(69)}1`;
    const expected = `0.${'0'.repeat(65)}1`;
    const raw = ohlcv([candle(start, 1)]);
    const baseAmount = { mint: base, amount: '1' };
    const quoteAmount = { mint: quote, amount };
    expect(computeBenchmark({ ...buy, tokenIn: quoteAmount, tokenOut: baseAmount }, raw, true)).toMatchObject({
      status: 'available', executedPrice: amount, gapBps: expected,
    });
    expect(computeBenchmark({ ...buy, tokenIn: baseAmount, tokenOut: quoteAmount }, raw, true)).toMatchObject({
      status: 'available', executedPrice: amount, gapBps: `-${expected}`,
    });
  });

  it('serializes repeating arithmetic within the decimal bound without exponent notation', () => {
    const trade = { ...buy, tokenIn: { mint: quote, amount: '1' }, tokenOut: { mint: base, amount: '3' } };
    expect(computeBenchmark(trade, ohlcv([candle(start, 1)]), true)).toMatchObject({
      status: 'available', executedPrice: `0.${'3'.repeat(78)}`, gapBps: `-6666.${'6'.repeat(73)}7`,
    });
  });

  it('selects latest usable candle irrespective of order and rejects overlap, zero volume and nonpositive close', () => {
    const raw = ohlcv([candle(start - 120, 9), candle(start + 60, 99), candle(start - 10, 90, 0), candle(start), candle(start + 1, -1)]);
    expect(computeBenchmark(buy, raw, true)).toMatchObject({ referencePrice: '10', referenceAgeSec: 35 });
  });

  it('includes candle at trade instant and 300s age but excludes 301s', () => {
    const raw = ohlcv([candle(start)]);
    expect(computeBenchmark({ ...buy, occurredAt: at(start + 60) }, raw, true)).toMatchObject({ referenceAgeSec: 0 });
    expect(computeBenchmark({ ...buy, occurredAt: at(start + 360) }, raw, true)).toMatchObject({ referenceAgeSec: 300 });
    expect(computeBenchmark({ ...buy, occurredAt: at(start + 361) }, raw, true)).toEqual({ status: 'unavailable', reason: 'NO_RECENT_PRE_TRADE_CANDLE' });
  });

  it('distinguishes absent pool, incompatible pair, unverified orientation, malformed market data and empty candles', () => {
    const raw = ohlcv([candle(start)]);
    expect(computeBenchmark({ ...buy, poolAddress: null }, undefined, false)).toEqual({ status: 'unavailable', reason: 'NO_POOL' });
    for (const value of [ohlcv([candle(start)], address(5)), ohlcv([candle(start)], 'bad'), { data: raw.data }]) {
      expect(computeBenchmark(buy, value, true)).toEqual({ status: 'unavailable', reason: 'UNSUPPORTED_PAIR' });
    }
    expect(computeBenchmark(buy, raw, false)).toEqual({ status: 'unavailable', reason: 'UNSUPPORTED_PAIR' });
    for (const value of [null, { meta: raw.meta }, ohlcv([[start]])]) {
      expect(computeBenchmark(buy, value, true)).toEqual({ status: 'unavailable', reason: 'MARKET_DATA_UNAVAILABLE' });
    }
    expect(computeBenchmark(buy, ohlcv([]), true)).toEqual({ status: 'unavailable', reason: 'NO_RECENT_PRE_TRADE_CANDLE' });
  });
});

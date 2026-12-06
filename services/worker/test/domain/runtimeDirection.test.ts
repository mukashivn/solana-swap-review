import { describe, expect, it } from 'vitest';
import type { PoolSwapSample } from '../../src/providers/types';
import { comparisonWindow } from '../../src/domain/pairComparison';
import { prepareRuntimeHistory, verifyRuntimeDirection } from '../../src/domain/runtimeDirection';

const baseMint = 'So11111111111111111111111111111111111111112';
const quoteMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const otherMint = '11111111111111111111111111111111';
const pool = { baseMint, quoteMint };
const window = comparisonWindow(1_800_000_025, 15);
const minute = window.endSec - 60;

function candle(open: number, low = 4, high = 5, close = 4): number[] {
  return [open, close, high, low, close, 100];
}

function history(rows = [candle(minute)]) {
  return {
    data: { attributes: { ohlcv_list: rows } },
    meta: { base: { address: baseMint }, quote: { address: quoteMint } },
  };
}

function swap(fromAmount = '1', toAmount = '4', overrides: Partial<PoolSwapSample> = {}): PoolSwapSample {
  return { timestampMs: minute * 1000 + 59_999, fromMint: baseMint, toMint: quoteMint, fromAmount, toAmount, anomalous: false, ...overrides };
}

function verify(swaps: PoolSwapSample[], rows?: number[][]) {
  const prepared = prepareRuntimeHistory(history(rows), pool, window);
  if (prepared.status !== 'ready') throw new Error(`Unexpected history status: ${prepared.status}`);
  return verifyRuntimeDirection(prepared, pool, swaps);
}

describe('runtime direction history', () => {
  it.each([0.5, 1, 2])('rejects latest closed parity price %s before trades', (close) => {
    const rows = [candle(minute - 60), candle(minute, close, close, close), candle(window.endSec)];
    expect(prepareRuntimeHistory(history(rows), pool, window).status).toBe('near_parity');
  });

  it.each([0.49999999999999994, 2.0000000000000004])('keeps strictly non-parity close %s eligible', (close) => {
    expect(prepareRuntimeHistory(history([candle(minute, close, close, close)]), pool, window).status).toBe('ready');
  });

  it('preserves no-data when no candle closed in the requested window', () => {
    const rows = [candle(window.startSec - 60), candle(window.endSec), candle(minute + 1)];
    expect(prepareRuntimeHistory(history(rows), pool, window)).toEqual({ status: 'no_data' });
  });

  it('rejects OHLCV metadata whose ordered mints differ from discovery', () => {
    const input = history();
    input.meta.base.address = quoteMint;
    input.meta.quote.address = baseMint;
    expect(prepareRuntimeHistory(input, pool, window)).toEqual({ status: 'failed', failureReason: 'ORIENTATION_UNVERIFIED' });
  });

  it('rejects conflicting duplicate minute ranges instead of arbitrarily accepting one', () => {
    expect(prepareRuntimeHistory(history([candle(minute), candle(minute, 3)]), pool, window))
      .toEqual({ status: 'failed', failureReason: 'UPSTREAM_ERROR' });
  });
});

describe('runtime swap evidence', () => {
  it.each(['3.98', '5.025'])('accepts direct widened boundary %s inclusively', (rate) => {
    expect(verify([swap('1', rate)])).toBe('VERIFIED');
  });

  it.each([
    '3.9799999999999999999999999999999999999999999999999999999999999999999999999999',
    '5.0250000000000000000000000000000000000000000000000000000000000000000000000001',
  ])('rejects a direct rate beyond the boundary at full precision: %s', (rate) => {
    expect(verify([swap('1', rate)])).toBe('SWAPS_DISAGREE');
  });

  it('uses mint identity for opposite swap direction and exact non-integer cross-products', () => {
    expect(verify([swap('11.94', '3', { fromMint: quoteMint, toMint: baseMint })])).toBe('VERIFIED');
  });

  it.each([
    ['0.0995', 0.05, 10],
    ['10.05', 0.1, 11],
  ])('rejects overlap at exact reciprocal boundary %s', (rate, low, high) => {
    expect(verify([swap('1', rate)], [candle(minute, low, high, 4)])).toBe('SWAPS_DISAGREE');
  });

  it.each([
    ['0.0994999999999999999999999999999999999999999999999999999999999999999999999999', 0.05, 10],
    ['10.05000000000000000000000000000000000000000000000000000000000000000000000001', 0.1, 11],
  ])('accepts direct but not reciprocal one digit outside reciprocal band: %s', (rate, low, high) => {
    expect(verify([swap('1', rate)], [candle(minute, low, high, 4)])).toBe('VERIFIED');
  });

  it.each(['0.199', '0.25125', '1'])('rejects reciprocal-only or neither match (%s)', (rate) => {
    expect(verify([swap('1', rate)])).toBe('SWAPS_DISAGREE');
  });

  it('ignores stale, open and missing minutes alongside a confirmed direct-only match', () => {
    const skipped = [window.startSec - 1, window.endSec, minute - 1].map((sec) =>
      swap('1', '999', { timestampMs: sec * 1000, fromMint: otherMint }));
    expect(verify([...skipped, swap()])).toBe('VERIFIED');
    expect(verify(skipped)).toBe('NO_RECENT_SWAPS');
  });

  it('ignores anomalies and nonpositive amounts in matching minutes', () => {
    const skipped = [swap('1', '999', { anomalous: true }), swap('0'), swap('1', '-4')];
    expect(verify([...skipped, swap()])).toBe('VERIFIED');
    expect(verify(skipped)).toBe('NO_RECENT_SWAPS');
  });

  it('rejects eligible swaps from another mint pair in either sequence order', () => {
    expect(verify([swap(), swap('1', '4', { toMint: otherMint })])).toBe('SWAP_PAIR_MISMATCH');
    expect(verify([swap('1', '4', { fromMint: otherMint }), swap()])).toBe('SWAP_PAIR_MISMATCH');
  });

  it('rejects a dissenting eligible sample after agreeing swaps', () => {
    expect(verify([swap(), swap('1', '4.9'), swap('1', '5.026')])).toBe('SWAPS_DISAGREE');
  });
});

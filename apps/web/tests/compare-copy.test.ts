import { describe, expect, it } from 'vitest';
import type { PairComparisonResult } from '../src/lib/api/client';
import {
  coverageCopy,
  DISCLAIMER_COPY,
  formatUtcWindowRange,
  insufficientCopy,
  leaderCopy,
  NO_POOL_FOUND_COPY,
  NO_USABLE_DATA_COPY,
  NOT_RANKED_COPY,
  partialCopy,
  poolStatusCopy,
  tieMinutesCopy,
} from '../src/features/compare-pools/utils/compareCopy';

const SELL = 'So11111111111111111111111111111111111111112';
const BUY = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

const baseResult: PairComparisonResult = {
  status: 'available',
  methodology: 'pair_minute_lead_v1',
  sellMint: SELL,
  buyMint: BUY,
  priceUnit: 'buy_per_sell',
  windowStart: '2026-01-01T10:00:00.000Z',
  windowEnd: '2026-01-01T11:00:00.000Z',
  requestedMinutes: 60,
  commonMinutes: 38,
  tieMinutes: 2,
  minimumCommonMinutes: 30,
  poolsChecked: 3,
  poolsCompared: 3,
  poolsFailed: 0,
  ranked: true,
  insufficientReason: null,
  notCompared: [],
  discovery: { sides: [{ side: 'sell', status: 'success', rowsSearched: 3 }], uniqueMatches: 2 },
  latestSharedMinute: null,
  singlePoolClose: null,
  pools: [
    { poolAddress: 'Pool1111111111111111111111111111111111111111', dex: 'Orca', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 45, minutesLed: 22, rank: 1 },
    { poolAddress: 'Pool2222222222222222222222222222222222222222', dex: 'Raydium', selectionOrder: 2, status: 'compared', failureReason: null, minutesWithData: 40, minutesLed: 14, rank: 2 },
    { poolAddress: 'Pool3333333333333333333333333333333333333333', dex: null, selectionOrder: 3, status: 'failed', failureReason: 'UPSTREAM_ERROR', minutesWithData: 0, minutesLed: 0, rank: null },
  ],
};

describe('compareCopy', () => {
  it('formats leader, coverage, partial and tie minutes per ui-contract', () => {
    expect(leaderCopy(baseResult)).toBe('Orca led in 22 of 38 comparable minutes');
    expect(coverageCopy(baseResult)).toBe('38 of 60 minutes had data across all 3 pools');
    expect(partialCopy(1)).toBe('Partial comparison · 1 pool(s) could not be loaded');
    expect(tieMinutesCopy(2)).toBe('2 minutes were tied');
    expect(NOT_RANKED_COPY).toBe('Not enough data to rank pools');
    expect(NO_POOL_FOUND_COPY).toBe('No matching pool found in the pool results searched');
    expect(NO_USABLE_DATA_COPY).toBe('Pools were found but none had usable price data in this window');
    expect(DISCLAIMER_COPY).toBe('Historical closing prices. Actual swap output depends on order size, fees and liquidity.');
  });

  it('handles co-ranked ties at rank 1 without claiming a sole leader', () => {
    const tiedResult: PairComparisonResult = {
      ...baseResult,
      pools: [
        { ...baseResult.pools[0]!, minutesLed: 18, rank: 1 },
        { ...baseResult.pools[1]!, minutesLed: 18, rank: 1 },
      ],
    };
    expect(leaderCopy(tiedResult)).toContain('tied');
    expect(leaderCopy(tiedResult)).toContain('18 of 38 comparable minutes');
  });

  it('maps insufficient reasons and per-pool statuses cleanly', () => {
    expect(insufficientCopy('NO_POOLS')).toBe('No matching pool found in the pool results searched');
    expect(insufficientCopy('NO_USABLE_POOLS')).toBe('Pools were found but none had usable price data in this window');
    expect(insufficientCopy('SINGLE_POOL')).toContain('One usable pool');
    expect(insufficientCopy('LOW_COMMON_MINUTES')).toBe('Not enough data to rank pools');
    expect(poolStatusCopy(baseResult.pools[0]!)).toBe('Led in 22 min');
    expect(poolStatusCopy({ ...baseResult.pools[2]!, failureReason: 'ORIENTATION_UNVERIFIED' })).toBe('Orientation unverified');
    expect(poolStatusCopy({ ...baseResult.pools[2]!, status: 'no_data', failureReason: null })).toBe('No candles in this window');
    expect(formatUtcWindowRange(baseResult.windowStart, baseResult.windowEnd)).toBe('(2026-01-01 10:00, 2026-01-01 11:00] UTC');
  });
});

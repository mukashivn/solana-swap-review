/** Test-only fixtures for feature 005 (web). Never import from application code. */
import type { components } from '../src/lib/api/schema';

export type PairResult = components['schemas']['PairComparisonResult'];

export const SOL = 'So11111111111111111111111111111111111111112';
export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const POOL_A = '3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv';
export const POOL_B = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
export const POOL_C = '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2';
export const POOL_UNVERIFIED = '5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6';

/** Fixed UTC instant used by deterministic UI expectations. */
export const FIXED_UTC = '2026-12-05T09:28:00.000Z';

export function pairResult(overrides: Partial<PairResult> = {}): PairResult {
  return {
    status: 'available',
    methodology: 'pair_minute_lead_v1',
    sellMint: SOL,
    buyMint: USDC,
    priceUnit: 'buy_per_sell',
    windowStart: '2026-12-05T09:13:00.000Z',
    windowEnd: FIXED_UTC,
    requestedMinutes: 15,
    commonMinutes: 15,
    tieMinutes: 0,
    minimumCommonMinutes: 8,
    poolsChecked: 2,
    poolsCompared: 2,
    poolsFailed: 0,
    ranked: true,
    insufficientReason: null,
    notCompared: [],
    discovery: { sides: [{ side: 'sell', status: 'success', rowsSearched: 3 }], uniqueMatches: 2 },
    latestSharedMinute: null,
    singlePoolClose: null,
    pools: [
      { poolAddress: POOL_A, dex: 'Raydium (CLMM)', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 15, minutesLed: 9, rank: 1 },
      { poolAddress: POOL_B, dex: 'Orca', selectionOrder: 2, status: 'compared', failureReason: null, minutesWithData: 15, minutesLed: 6, rank: 2 },
    ],
    ...overrides,
  } as PairResult;
}

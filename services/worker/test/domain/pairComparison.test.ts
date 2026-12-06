import { describe, expect, it } from 'vitest';
import bs58 from 'bs58';
import Decimal from 'decimal.js';
import {
  PAIR_ORIENTATION_MODES,
  buildPairResult,
  comparisonWindow,
  normalizeToBuyPerSell,
  orientationMode,
  pairObservations,
  parsePairCandidates,
  rankMinuteLead,
  selectPairPools,
  unorderedPairKey,
  type DiscoveredPairPool,
  type OrientationRegistry,
  type PairCandidate,
} from '../../src/domain/pairComparison';
import { METEORA_UNVERIFIED, solUsdcMeteoraAheadPage } from '../fixtures/feature005';

const key = (n: number) => bs58.encode(new Uint8Array(32).fill(n));
const SELL = key(11);
const BUY = key(12);
const OTHER = key(13);
const P1 = key(21);
const P2 = key(22);
const P3 = key(23);
const P4 = key(24);

const rel = (id: string, type = 'token') => ({ data: { id, type } });
const rawPool = (address: string, b = 'SELL', q = 'BUY', dexId = 'd1') => ({
  type: 'pool',
  attributes: { address },
  relationships: { base_token: rel(b), quote_token: rel(q), dex: rel(dexId, 'dex') },
});
const included = [
  { type: 'token', id: 'SELL', attributes: { address: SELL } },
  { type: 'token', id: 'BUY', attributes: { address: BUY } },
  { type: 'token', id: 'OTHER', attributes: { address: OTHER } },
  { type: 'dex', id: 'd1', attributes: { name: 'Orca' } },
  { type: 'dex', id: 'd2', attributes: { name: 'Raydium' } },
];

const DISC = { sides: [{ side: 'sell' as const, status: 'success' as const, rowsSearched: 3 }], uniqueMatches: 3 };

describe('pairComparison core (T011)', () => {
  it('computes exact UTC closed-minute window (end exclusive start, inclusive end)', () => {
    const win15 = comparisonWindow(1_767_268_835, 15);
    expect(win15.endSec).toBe(1_767_268_800);
    expect(win15.startSec).toBe(1_767_268_800 - 15 * 60);
    expect(win15.minutes).toHaveLength(15);
    expect(win15.minutes[0]).toBe(win15.startSec + 60);
    expect(win15.minutes[14]).toBe(win15.endSec);

    const win60 = comparisonWindow(1_767_268_800, 60);
    expect(win60.minutes).toHaveLength(60);
    expect(win60.minutes[0]).toBe(1_767_268_800 - 59 * 60);
    expect(win60.minutes[59]).toBe(1_767_268_800);
  });

  it('counts common minutes, tie minutes without lead credit, dense co-ranks, and satisfies invariant', () => {
    const win = comparisonWindow(1_767_268_800, 15);
    const m = win.minutes;
    const obsA = new Map<number, Decimal>();
    const obsB = new Map<number, Decimal>();
    const obsC = new Map<number, Decimal>();

    // 10 common minutes:
    // m[0..3]: A leads (4)
    // m[4..7]: B leads (4)
    // m[8]: C leads (1)
    // m[9]: A & B tie (1 tieMinute, no credit)
    for (let i = 0; i < 10; i++) {
      if (i <= 3) {
        obsA.set(m[i]!, new Decimal('10'));
        obsB.set(m[i]!, new Decimal('9'));
        obsC.set(m[i]!, new Decimal('8'));
      } else if (i <= 7) {
        obsA.set(m[i]!, new Decimal('9'));
        obsB.set(m[i]!, new Decimal('10'));
        obsC.set(m[i]!, new Decimal('8'));
      } else if (i === 8) {
        obsA.set(m[i]!, new Decimal('8'));
        obsB.set(m[i]!, new Decimal('8'));
        obsC.set(m[i]!, new Decimal('11'));
      } else {
        obsA.set(m[i]!, new Decimal('10'));
        obsB.set(m[i]!, new Decimal('10'));
        obsC.set(m[i]!, new Decimal('9'));
      }
    }
    // m[10] only A & B have data -> not common
    obsA.set(m[10]!, new Decimal('15'));
    obsB.set(m[10]!, new Decimal('14'));

    const ranking = rankMinuteLead(
      [
        { poolAddress: P1, selectionOrder: 1, observations: obsA },
        { poolAddress: P2, selectionOrder: 2, observations: obsB },
        { poolAddress: P3, selectionOrder: 3, observations: obsC },
      ],
      win,
    );

    expect(ranking.commonMinutes).toBe(10);
    expect(ranking.tieMinutes).toBe(1);
    expect(ranking.minutesLed.get(P1)).toBe(4);
    expect(ranking.minutesLed.get(P2)).toBe(4);
    expect(ranking.minutesLed.get(P3)).toBe(1);
    // Invariant: tieMinutes + sum(minutesLed) === commonMinutes
    expect(ranking.tieMinutes + 4 + 4 + 1).toBe(ranking.commonMinutes);
    // Dense co-rank: 4, 4 -> rank 1; 1 -> rank 2
    expect(ranking.ranks.get(P1)).toBe(1);
    expect(ranking.ranks.get(P2)).toBe(1);
    expect(ranking.ranks.get(P3)).toBe(2);
    // Latest close at latest common minute (m[9]), not m[10]
    expect(ranking.latestClose.get(P1)).toBe('10');
    expect(ranking.latestClose.get(P3)).toBe('9');
  });

  it('derives statuses NO_POOLS, NO_USABLE_POOLS, SINGLE_POOL, LOW_COMMON_MINUTES (7/15 & 29/60), partial, available, and treats no_data as non-failed', () => {
    const win15 = comparisonWindow(1_767_268_800, 15);
    const win60 = comparisonWindow(1_767_268_800, 60);

    // 0 pools -> NO_POOLS
    expect(buildPairResult({ discovery: { ...DISC, uniqueMatches: 0 }, sellMint: SELL, buyMint: BUY, window: win15, poolStates: [] })).toMatchObject({
      status: 'insufficient_data',
      ranked: false,
      insufficientReason: 'NO_POOLS',
      poolsChecked: 0,
      poolsCompared: 0,
      poolsFailed: 0,
    });

    // matches found, none verified -> NO_VERIFIED_POOLS (not NO_POOLS)
    expect(buildPairResult({ discovery: { ...DISC, uniqueMatches: 2 }, sellMint: SELL, buyMint: BUY, window: win15, poolStates: [] })).toMatchObject({
      status: 'insufficient_data',
      insufficientReason: 'NO_VERIFIED_POOLS',
      poolsFailed: 0,
    });

    // 3 pools all failed/no_data/unverified -> NO_USABLE_POOLS
    const noUsable = buildPairResult({ discovery: DISC,
      sellMint: SELL,
      buyMint: BUY,
      window: win15,
      poolStates: [
        { poolAddress: P1, dex: 'Orca', selectionOrder: 1, status: 'failed', failureReason: 'UPSTREAM_ERROR', minutesWithData: 0 },
        { poolAddress: P2, dex: 'Raydium', selectionOrder: 2, status: 'no_data', failureReason: null, minutesWithData: 0 },
        { poolAddress: P3, dex: null, selectionOrder: 3, status: 'failed', failureReason: 'ORIENTATION_UNVERIFIED', minutesWithData: 0 },
      ],
    });
    expect(noUsable).toMatchObject({
      status: 'insufficient_data',
      ranked: false,
      insufficientReason: 'NO_USABLE_POOLS',
      poolsChecked: 3,
      poolsCompared: 0,
      poolsFailed: 1, // technical failures only: no_data and ORIENTATION_UNVERIFIED are not failures
    });

    // 1 usable pool -> SINGLE_POOL
    const singleObs = new Map(win15.minutes.map((m) => [m, new Decimal('10')]));
    expect(buildPairResult({ discovery: DISC,
      sellMint: SELL,
      buyMint: BUY,
      window: win15,
      poolStates: [
        { poolAddress: P1, dex: 'Orca', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 15, observations: singleObs },
        { poolAddress: P2, dex: 'Raydium', selectionOrder: 2, status: 'no_data', failureReason: null, minutesWithData: 0 },
      ],
    })).toMatchObject({
      status: 'insufficient_data',
      ranked: false,
      insufficientReason: 'SINGLE_POOL',
      poolsCompared: 1,
      poolsFailed: 0,
    });

    // 7/15 common -> LOW_COMMON_MINUTES
    const obs7a = new Map(win15.minutes.slice(0, 7).map((m) => [m, new Decimal('10')]));
    const obs7b = new Map(win15.minutes.slice(0, 7).map((m) => [m, new Decimal('9')]));
    expect(buildPairResult({ discovery: DISC,
      sellMint: SELL,
      buyMint: BUY,
      window: win15,
      poolStates: [
        { poolAddress: P1, dex: 'Orca', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 7, observations: obs7a },
        { poolAddress: P2, dex: 'Raydium', selectionOrder: 2, status: 'compared', failureReason: null, minutesWithData: 7, observations: obs7b },
      ],
    })).toMatchObject({
      status: 'insufficient_data',
      ranked: false,
      insufficientReason: 'LOW_COMMON_MINUTES',
      commonMinutes: 7,
      minimumCommonMinutes: 8,
    });

    // 29/60 common -> LOW_COMMON_MINUTES
    const obs29a = new Map(win60.minutes.slice(0, 29).map((m) => [m, new Decimal('10')]));
    const obs29b = new Map(win60.minutes.slice(0, 29).map((m) => [m, new Decimal('9')]));
    expect(buildPairResult({ discovery: DISC,
      sellMint: SELL,
      buyMint: BUY,
      window: win60,
      poolStates: [
        { poolAddress: P1, dex: 'Orca', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 29, observations: obs29a },
        { poolAddress: P2, dex: 'Raydium', selectionOrder: 2, status: 'compared', failureReason: null, minutesWithData: 29, observations: obs29b },
      ],
    })).toMatchObject({
      status: 'insufficient_data',
      ranked: false,
      insufficientReason: 'LOW_COMMON_MINUTES',
      commonMinutes: 29,
      minimumCommonMinutes: 30,
    });

    // 1 failed + 2 ok meeting threshold (8/15) -> partial
    const obs8a = new Map(win15.minutes.slice(0, 8).map((m) => [m, new Decimal('9')]));
    const obs8b = new Map(win15.minutes.slice(0, 8).map((m) => [m, new Decimal('10')]));
    const partialRes = buildPairResult({ discovery: DISC,
      sellMint: SELL,
      buyMint: BUY,
      window: win15,
      poolStates: [
        { poolAddress: P1, dex: 'Orca', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 8, observations: obs8a },
        { poolAddress: P2, dex: 'Raydium', selectionOrder: 2, status: 'failed', failureReason: 'UPSTREAM_ERROR', minutesWithData: 0 },
        { poolAddress: P3, dex: 'Meteora', selectionOrder: 3, status: 'compared', failureReason: null, minutesWithData: 8, observations: obs8b },
      ],
    });
    expect(partialRes).toMatchObject({
      status: 'partial',
      ranked: true,
      insufficientReason: null,
      commonMinutes: 8,
      poolsChecked: 3,
      poolsCompared: 2,
      poolsFailed: 1,
    });
    expect(partialRes.pools.map((p) => [p.poolAddress, p.rank, p.minutesLed])).toEqual([
      [P3, 1, 8],
      [P1, 2, 0],
      [P2, null, 0],
    ]);

    // 1 selected no_data + 2 ok meeting threshold -> partial (not all selected pools comparable) without a technical failure
    const availWithNoData = buildPairResult({ discovery: DISC,
      sellMint: SELL,
      buyMint: BUY,
      window: win15,
      poolStates: [
        { poolAddress: P1, dex: 'Orca', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 8, observations: obs8a },
        { poolAddress: P2, dex: 'Raydium', selectionOrder: 2, status: 'no_data', failureReason: null, minutesWithData: 0 },
        { poolAddress: P3, dex: 'Meteora', selectionOrder: 3, status: 'compared', failureReason: null, minutesWithData: 8, observations: obs8b },
      ],
    });
    expect(availWithNoData).toMatchObject({ status: 'partial', ranked: true, poolsFailed: 0, poolsCompared: 2, poolsChecked: 3 });
  });
});

const WSOL_ = 'So11111111111111111111111111111111111111112';
const USDC_ = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
type Row = { pool: string; base?: string; quote?: string; dex?: string; reserve?: unknown; volume?: unknown };
const pageOf = (rows: readonly Row[]) => ({
  data: rows.map((r) => ({
    type: 'pool',
    attributes: {
      address: r.pool,
      ...(r.reserve !== undefined ? { reserve_in_usd: r.reserve } : {}),
      ...(r.volume !== undefined ? { volume_usd: { h24: r.volume } } : {}),
    },
    relationships: {
      base_token: rel(`T${r.base ?? 'SELL'}`),
      quote_token: rel(`T${r.quote ?? 'BUY'}`),
      dex: rel(r.dex ?? 'd1', 'dex'),
    },
  })),
  included: [
    ...[...new Set(rows.flatMap((r) => [r.base ?? 'SELL', r.quote ?? 'BUY']))].map((name) => ({
      type: 'token',
      id: `T${name}`,
      attributes: { address: name === 'SELL' ? SELL : name === 'BUY' ? BUY : name },
    })),
    { type: 'dex', id: 'd1', attributes: { name: 'Orca' } },
    { type: 'dex', id: 'd2', attributes: { name: 'Raydium' } },
  ],
});
const verifiedRegistry = (pools: readonly string[]): OrientationRegistry =>
  pools.flatMap((poolAddress) =>
    (['sell_is_base', 'sell_is_quote'] as const).map((orientation) => ({
      pairKey: unorderedPairKey(SELL, BUY),
      poolAddress,
      discoveryBaseMint: SELL,
      discoveryQuoteMint: BUY,
      orientation,
      config: orientation === 'sell_is_base' ? ({ mode: 'mint', conversion: 'as_is' } as const) : ({ mode: 'base_literal' } as const),
    })),
  );
const addr = (n: number) => key(40 + n);
const candidate = (poolAddress: string, extra: Partial<PairCandidate> = {}): PairCandidate => ({
  poolAddress,
  dex: 'Orca',
  baseMint: SELL,
  quoteMint: BUY,
  reserveUsd: null,
  volume24hUsd: null,
  conflicted: false,
  ...extra,
});

describe('pool candidates (T005)', () => {
  it('scans at most 20 raw rows, keeps only exact pairs, dedupes by address and keeps the maximum valid metric', () => {
    const rows: Row[] = [
      { pool: P4, base: 'SELL', quote: 'OTHER' },
      { pool: P1, base: 'BUY', quote: 'SELL', reserve: '100', volume: '5' },
      { pool: P1, base: 'BUY', quote: 'SELL', reserve: '250.5', volume: '3' },
      { pool: P2, reserve: '-1', volume: 'NaN' },
      { pool: P3, reserve: '1e5', volume: '0' },
      ...Array.from({ length: 15 }, (_, i) => ({ pool: addr(i) })),
      { pool: addr(99) },
    ];
    expect(rows.length).toBe(21);
    const parsed = parsePairCandidates(pageOf(rows), SELL, BUY)!;
    expect(parsed.rowsScanned).toBe(20);
    expect(parsed.candidates.map((c) => c.poolAddress)).not.toContain(addr(99));
    expect(parsed.candidates.find((c) => c.poolAddress === P4)).toBeUndefined();
    const merged = parsed.candidates.find((c) => c.poolAddress === P1)!;
    expect(merged.reserveUsd?.toFixed()).toBe('250.5');
    expect(merged.volume24hUsd?.toFixed()).toBe('5');
    expect(parsed.candidates.filter((c) => c.poolAddress === P1)).toHaveLength(1);
    const invalid = parsed.candidates.find((c) => c.poolAddress === P2)!;
    expect(invalid.reserveUsd).toBeNull();
    expect(invalid.volume24hUsd).toBeNull();
    expect(parsed.candidates.find((c) => c.poolAddress === P3)!.reserveUsd).toBeNull();
    expect(parsePairCandidates({ data: 'bad' }, SELL, BUY)).toBeNull();
    expect(parsePairCandidates({ data: [] }, SELL, BUY)).toEqual({ rowsScanned: 0, candidates: [] });
  });

  it('quarantines an address whose ordered base/quote differs between rows', () => {
    const parsed = parsePairCandidates(pageOf([{ pool: P1, base: 'SELL', quote: 'BUY' }, { pool: P1, base: 'BUY', quote: 'SELL' }]), SELL, BUY)!;
    expect(parsed.candidates).toHaveLength(1);
    expect(parsed.candidates[0]).toMatchObject({ poolAddress: P1, conflicted: true, reserveUsd: null, volume24hUsd: null });
    const picked = selectPairPools(parsed.candidates, SELL, verifiedRegistry([P1]));
    expect(picked.selected).toEqual([]);
    expect(picked.notCompared).toEqual([{ poolAddress: P1, dex: 'Orca', reason: 'ORIENTATION_UNVERIFIED' }]);
  });

  it('treats mint identity as case-sensitive', () => {
    const lower = pageOf([{ pool: P1, base: SELL.toLowerCase(), quote: 'BUY' }]);
    expect(parsePairCandidates(lower, SELL, BUY)!.candidates).toEqual([]);
  });
});

describe('verified-first selection (T005)', () => {
  it('ranks all verified SOL/USDC pools when an unverified Meteora pool precedes Raydium AMM', () => {
    const parsed = parsePairCandidates(solUsdcMeteoraAheadPage(), WSOL_, USDC_)!;
    const picked = selectPairPools(parsed.candidates, WSOL_, PAIR_ORIENTATION_MODES);
    expect(picked.selected.map((p) => [p.poolAddress, p.selectionOrder])).toEqual([
      [ORCA_SOL_USDC, 1],
      [RAY_CLMM_SOL_USDC, 2],
      [RAY_AMM_SOL_USDC, 3],
    ]);
    expect(picked.notCompared).toEqual([{ poolAddress: METEORA_UNVERIFIED, dex: 'Meteora', reason: 'ORIENTATION_UNVERIFIED' }]);
  });

  it('orders verified pools by reserve, then 24h volume, missing last, then address; ignores provider order', () => {
    const registry = verifiedRegistry([addr(1), addr(2), addr(3), addr(4)]);
    const candidates = [
      candidate(addr(4), { reserveUsd: null, volume24hUsd: null }),
      candidate(addr(3), { reserveUsd: new Decimal('10'), volume24hUsd: new Decimal('1') }),
      candidate(addr(2), { reserveUsd: new Decimal('10'), volume24hUsd: new Decimal('9') }),
      candidate(addr(1), { reserveUsd: new Decimal('5'), volume24hUsd: new Decimal('99') }),
    ];
    const picked = selectPairPools(candidates, SELL, registry);
    expect(picked.selected.map((p) => p.poolAddress)).toEqual([addr(2), addr(3), addr(1)]);
    expect(picked.notCompared).toEqual([{ poolAddress: addr(4), dex: 'Orca', reason: 'SELECTION_CAP' }]);

    const shuffled = selectPairPools([...candidates].reverse(), SELL, registry);
    expect(shuffled).toEqual(picked);

    const tie = selectPairPools([candidate(addr(2)), candidate(addr(1))], SELL, registry);
    expect(tie.selected.map((p) => p.poolAddress)).toEqual([addr(1), addr(2)].sort());
  });

  it('caps verified selection at 3 and reports the overflow as SELECTION_CAP without duplicating selected rows', () => {
    const all = [1, 2, 3, 4, 5].map((n) => candidate(addr(n), { reserveUsd: new Decimal(100 - n) }));
    const picked = selectPairPools(all, SELL, verifiedRegistry(all.map((c) => c.poolAddress)));
    expect(picked.selected).toHaveLength(3);
    expect(picked.notCompared.map((n) => n.reason)).toEqual(['SELECTION_CAP', 'SELECTION_CAP']);
    const selected = new Set(picked.selected.map((p) => p.poolAddress));
    expect(picked.notCompared.every((n) => !selected.has(n.poolAddress))).toBe(true);
  });

  it('never selects an unverified pool even when fewer than 3 verified pools exist', () => {
    const picked = selectPairPools([candidate(addr(1)), candidate(addr(2))], SELL, verifiedRegistry([addr(1)]));
    expect(picked.selected.map((p) => p.poolAddress)).toEqual([addr(1)]);
    expect(picked.notCompared).toEqual([{ poolAddress: addr(2), dex: 'Orca', reason: 'ORIENTATION_UNVERIFIED' }]);
  });
});

const WSOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const ORCA_SOL_USDC = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
const RAY_CLMM_SOL_USDC = '3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv';
const RAY_AMM_SOL_USDC = '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2';

describe('pairComparison normalization & orientation (T009)', () => {
  it('resolves T002 verified registry entries and rejects unprobed pairs, unseen pools, or changed metadata', () => {
    const orcaPool: DiscoveredPairPool = {
      poolAddress: ORCA_SOL_USDC,
      dex: 'Orca',
      baseMint: WSOL,
      quoteMint: USDC,
      selectionOrder: 1,
    };
    const clmmPool: DiscoveredPairPool = {
      poolAddress: RAY_CLMM_SOL_USDC,
      dex: 'Raydium (CLMM)',
      baseMint: WSOL,
      quoteMint: USDC,
      selectionOrder: 2,
    };
    const ammPool: DiscoveredPairPool = {
      poolAddress: RAY_AMM_SOL_USDC,
      dex: 'Raydium',
      baseMint: WSOL,
      quoteMint: USDC,
      selectionOrder: 3,
    };

    expect(orientationMode(orcaPool, WSOL, PAIR_ORIENTATION_MODES)).toEqual({ mode: 'mint', conversion: 'as_is' });
    expect(orientationMode(orcaPool, USDC, PAIR_ORIENTATION_MODES)).toEqual({ mode: 'base_literal' });
    expect(orientationMode(clmmPool, WSOL, PAIR_ORIENTATION_MODES)).toEqual({ mode: 'mint', conversion: 'as_is' });
    expect(orientationMode(clmmPool, USDC, PAIR_ORIENTATION_MODES)).toEqual({ mode: 'base_literal' });
    expect(orientationMode(ammPool, WSOL, PAIR_ORIENTATION_MODES)).toEqual({ mode: 'mint', conversion: 'as_is' });
    expect(orientationMode(ammPool, USDC, PAIR_ORIENTATION_MODES)).toEqual({ mode: 'base_literal' });

    // Unprobed JUP/SOL pair
    expect(
      orientationMode({ poolAddress: key(31), baseMint: JUP, quoteMint: WSOL }, JUP, PAIR_ORIENTATION_MODES),
    ).toEqual({ mode: 'unverified' });

    // Unseen SOL/USDC pool
    expect(
      orientationMode({ poolAddress: key(32), baseMint: WSOL, quoteMint: USDC }, WSOL, PAIR_ORIENTATION_MODES),
    ).toEqual({ mode: 'unverified' });

    // Changed ordered metadata on a probed pool address
    expect(
      orientationMode({ poolAddress: ORCA_SOL_USDC, baseMint: USDC, quoteMint: WSOL }, WSOL, PAIR_ORIENTATION_MODES),
    ).toEqual({ mode: 'unverified' });
  });

  it('normalizes close prices strictly by config mode (never inverting solely on base/quote reversal)', () => {
    const reversedMeta = { baseMint: BUY, quoteMint: SELL };
    const forwardMeta = { baseMint: SELL, quoteMint: BUY };

    // mint + as_is on a reversed base/quote pool -> NO inversion
    expect(normalizeToBuyPerSell(56.84, reversedMeta, SELL, BUY, { mode: 'mint', conversion: 'as_is' })?.toString()).toBe('56.84');

    // mint + reciprocal -> 1 / close
    expect(normalizeToBuyPerSell('2', forwardMeta, SELL, BUY, { mode: 'mint', conversion: 'reciprocal' })?.toString()).toBe('0.5');

    // base_literal uses verified ordered meta
    expect(normalizeToBuyPerSell('56.84', forwardMeta, SELL, BUY, { mode: 'base_literal' })?.toString()).toBe('56.84');
    expect(normalizeToBuyPerSell('56.84259605497309', { baseMint: WSOL, quoteMint: USDC }, USDC, WSOL, { mode: 'base_literal' })?.toFixed(10)).toBe('0.0175924407');

    // unverified -> null
    expect(normalizeToBuyPerSell('56.84', forwardMeta, SELL, BUY, { mode: 'unverified' })).toBeNull();
  });

  it('filters OHLCV window, excludes invalid/in-progress/zero candles, dedupes minutes, and enforces meta integrity', () => {
    const win = comparisonWindow(1_796_462_780, 15); // endSec = 1796462760, startSec = 1796461860
    const sLatest = win.endSec - 60; // open = 1796462700 -> close = 1796462760
    const sPrior = sLatest - 60;
    const orcaPool: DiscoveredPairPool = {
      poolAddress: ORCA_SOL_USDC,
      dex: 'Orca',
      baseMint: WSOL,
      quoteMint: USDC,
      selectionOrder: 1,
    };

    const rawValid = {
      meta: { base: { address: WSOL }, quote: { address: USDC } },
      data: {
        attributes: {
          ohlcv_list: [
            [win.endSec, 56, 56, 56, 56.9, 100],      // in-progress (close = endSec + 60 > endSec) -> excluded
            [sLatest, 56, 57, 56, 56.84259605497309, 113154.19], // valid close = endSec
            [sLatest, 56, 57, 56, 56.84259605497309, 113154.19], // exact duplicate -> first wins
            [sPrior, 56, 57, 56, 56.8, 0],            // zero volume -> excluded
            [sPrior - 60, 56, 57, 56, 0, 10],         // zero close -> excluded
            [sPrior - 120, 56, 57, 56, 56.5, 50],     // valid
            [win.startSec - 60, 56, 57, 56, 55, 50],  // close = startSec (not > startSec) -> excluded
          ],
        },
      },
    };

    const obsSellSol = pairObservations(rawValid, orcaPool, WSOL, USDC, win);
    expect(obsSellSol.status).toBe('compared');
    if (obsSellSol.status === 'compared') {
      expect(obsSellSol.observations.size).toBe(2);
      expect(obsSellSol.observations.get(sLatest + 60)?.toString()).toBe('56.84259605497309');
      expect(obsSellSol.observations.get(sPrior - 120 + 60)?.toString()).toBe('56.5');
    }

    // Reversed sell direction (sell USDC for WSOL) uses base_literal -> reciprocal of base close
    const obsSellUsdc = pairObservations(rawValid, orcaPool, USDC, WSOL, win);
    expect(obsSellUsdc.status).toBe('compared');
    if (obsSellUsdc.status === 'compared') {
      expect(obsSellUsdc.observations.get(sLatest + 60)?.toDecimalPlaces(16).toString()).toBe('0.0175924406941739');
    }

    // Differing duplicate close values at the same minute -> failed / UPSTREAM_ERROR
    const differingDupRaw = {
      meta: { base: { address: WSOL }, quote: { address: USDC } },
      data: {
        attributes: {
          ohlcv_list: [
            [sLatest, 56, 57, 56, 56.84, 100],
            [sLatest, 56, 57, 56, 57.1, 100],
          ],
        },
      },
    };
    expect(pairObservations(differingDupRaw, orcaPool, WSOL, USDC, win)).toEqual({
      status: 'failed',
      failureReason: 'UPSTREAM_ERROR',
    });

    // Swapped meta vs discovery -> ORIENTATION_UNVERIFIED
    const swappedMetaRaw = {
      meta: { base: { address: USDC }, quote: { address: WSOL } },
      data: { attributes: { ohlcv_list: [[sLatest, 0.01, 0.02, 0.01, 0.0175, 100]] } },
    };
    expect(pairObservations(swappedMetaRaw, orcaPool, WSOL, USDC, win)).toEqual({
      status: 'failed',
      failureReason: 'ORIENTATION_UNVERIFIED',
    });

    // Missing meta -> ORIENTATION_UNVERIFIED
    const missingMetaRaw = { data: { attributes: { ohlcv_list: [[sLatest, 56, 57, 56, 56.8, 10]] } } };
    expect(pairObservations(missingMetaRaw, orcaPool, WSOL, USDC, win)).toEqual({
      status: 'failed',
      failureReason: 'ORIENTATION_UNVERIFIED',
    });

    // Unprobed pool -> ORIENTATION_UNVERIFIED
    const customRegistry: OrientationRegistry = [];
    expect(pairObservations(rawValid, orcaPool, WSOL, USDC, win, orientationMode(orcaPool, WSOL, customRegistry))).toEqual({
      status: 'failed',
      failureReason: 'ORIENTATION_UNVERIFIED',
    });

    // Empty ohlcv_list with valid ordered meta -> no_data
    const emptyOhlcv = {
      meta: { base: { address: WSOL }, quote: { address: USDC } },
      data: { attributes: { ohlcv_list: [] } },
    };
    expect(pairObservations(emptyOhlcv, orcaPool, WSOL, USDC, win)).toEqual({
      status: 'no_data',
      failureReason: null,
    });
  });
});

describe('latest shared minute snapshot (US5, T030)', () => {
  const win = comparisonWindow(1_767_268_800, 15);
  const m = win.minutes;
  const obs = (entries: Array<[number, string]>) => new Map(entries.map(([i, v]) => [m[i]!, new Decimal(v)]));
  const state = (poolAddress: string, selectionOrder: 1 | 2 | 3, observations: Map<number, Decimal>) => ({
    poolAddress, dex: 'Orca', selectionOrder, status: 'compared' as const, failureReason: null, minutesWithData: observations.size, observations,
  });
  const build = (poolStates: ReturnType<typeof state>[], window = win) =>
    buildPairResult({ discovery: DISC, sellMint: SELL, buyMint: BUY, window, poolStates });
  const run = (from: number, to: number, value: string): Array<[number, string]> =>
    Array.from({ length: to - from + 1 }, (_, k) => [from + k, value]);

  it('uses the latest minute every compared pool has, not the newest candle of one pool', () => {
    const a = obs([...run(0, 11, '10'), [12, '10.5']]);
    const b = obs(run(0, 11, '9.75'));
    const result = build([state(P1, 1, a), state(P2, 2, b)]);
    expect(result.latestSharedMinute).toEqual({
      closedAt: new Date(m[11]! * 1000).toISOString(),
      pools: [
        { poolAddress: P1, close: '10', gapFromHighest: '0', isHighest: true },
        { poolAddress: P2, close: '9.75', gapFromHighest: '0.25', isHighest: false },
      ],
    });
  });

  it('flags every exact maximum with a zero gap', () => {
    const result = build([
      state(P1, 1, obs(run(0, 9, '5.1234567890123456789'))),
      state(P2, 2, obs(run(0, 9, '5.1234567890123456789'))),
      state(P3, 3, obs(run(0, 9, '5.1234567890123456780'))),
    ]);
    const pools = result.latestSharedMinute!.pools;
    expect(pools.map((p) => p.isHighest)).toEqual([true, true, false]);
    expect(pools[0]!.gapFromHighest).toBe('0');
    expect(pools[2]!.gapFromHighest).toBe('0.0000000000000000009');
  });

  it('keeps magnitude exact when opposite pools lead different minutes', () => {
    const a = obs([...run(0, 4, '10'), ...run(5, 9, '9')]);
    const b = obs([...run(0, 4, '9'), ...run(5, 9, '10')]);
    const result = build([state(P1, 1, a), state(P2, 2, b)]);
    expect(result.latestSharedMinute!.pools).toEqual([
      { poolAddress: P1, close: '9', gapFromHighest: '1', isHighest: false },
      { poolAddress: P2, close: '10', gapFromHighest: '0', isHighest: true },
    ]);
  });

  it('gives a factual snapshot below the rank floor but no ranking', () => {
    const result = build([state(P1, 1, obs(run(0, 6, '10'))), state(P2, 2, obs(run(0, 6, '9')))]);
    expect(result).toMatchObject({ ranked: false, insufficientReason: 'LOW_COMMON_MINUTES', commonMinutes: 7 });
    expect(result.latestSharedMinute?.pools.map((p) => p.gapFromHighest)).toEqual(['0', '1']);
  });

  it('has no snapshot when pools share no minute', () => {
    const result = build([state(P1, 1, obs(run(0, 4, '10'))), state(P2, 2, obs(run(5, 9, '9')))]);
    expect(result.latestSharedMinute).toBeNull();
    expect(result.singlePoolClose).toBeNull();
  });

  it('single usable pool exposes only its own latest close, never a gap or rank', () => {
    const result = build([
      state(P1, 1, obs([...run(0, 13, '10'), [14, '10.2']])),
      { poolAddress: P2, dex: 'Raydium', selectionOrder: 2, status: 'no_data' as const, failureReason: null, minutesWithData: 0 } as never,
    ]);
    expect(result.latestSharedMinute).toBeNull();
    expect(result.singlePoolClose).toEqual({ poolAddress: P1, closedAt: new Date(m[14]! * 1000).toISOString(), close: '10.2' });
    expect(result.pools.every((p) => p.rank === null)).toBe(true);
  });

  it('has neither snapshot nor single close when nothing compared', () => {
    const result = build([]);
    expect(result.latestSharedMinute).toBeNull();
    expect(result.singlePoolClose).toBeNull();
  });

  it('reaches the floor exactly at 8/15 and 30/60 with a snapshot', () => {
    const win60 = comparisonWindow(1_767_268_800, 60);
    const mm = win60.minutes;
    const o = (n: number, v: string) => new Map(mm.slice(0, n).map((x) => [x, new Decimal(v)]));
    const r = buildPairResult({
      discovery: DISC, sellMint: SELL, buyMint: BUY, window: win60,
      poolStates: [state(P1, 1, o(30, '2')), state(P2, 2, o(30, '1'))],
    });
    expect(r).toMatchObject({ ranked: true, commonMinutes: 30 });
    expect(r.latestSharedMinute?.closedAt).toBe(new Date(mm[29]! * 1000).toISOString());
  });
});

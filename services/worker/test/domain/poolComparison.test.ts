import { describe, expect, it } from 'vitest';
import bs58 from 'bs58';
import type { components } from '../../../../apps/web/src/lib/api/schema';
import {
  alignedPeerClose,
  buildPoolComparison,
  buildPoolComparisonV2,
  chooseMostFavorablePeer,
  chooseQualifiedPeer,
  evaluatePeerCandleV2,
  parsePeerCandidates,
  type PeerCandidate,
} from '../../src/domain/poolComparison';
import type { PoolTrade } from '../../src/domain/normalize';

const key = (n: number, size = 32) => bs58.encode(new Uint8Array(size).fill(n));
const [base, quote, actual, first, second, third, impostor] = [11, 12, 13, 14, 15, 16, 17].map(n => key(n)) as [string, string, string, string, string, string, string];
const start = 1_767_268_800;
const at = (s: number) => new Date(s * 1000).toISOString();
const primary: components['schemas']['AvailableAnalysis'] = {
  status: 'available', methodology: 'prior_pool_1m_close_v1', direction: 'buy_base', baseMint: base, quoteMint: quote,
  referenceAt: at(start + 60), referenceAgeSec: 35, referencePrice: '101', executedPrice: '102', gapBps: '99.009900990099',
};
const trade: PoolTrade = {
  id: 'row', signature: key(18, 64), poolAddress: actual, dex: 'Actual', occurredAt: at(start + 95),
  tokenIn: { mint: quote, amount: '102' }, tokenOut: { mint: base, amount: '1' }, reportedVolumeUsd: null,
};
const rel = (id: string, type = 'token') => ({ data: { id, type } });
const pool = (address: string, b = 'B', q = 'Q', created?: string | null) => ({
  type: 'pool', attributes: { address, ...(created === undefined ? {} : { pool_created_at: created }) },
  relationships: { base_token: rel(b), quote_token: rel(q), dex: rel('venue', 'dex') },
});
const included = [['B', base], ['Q', quote], ['LOOKALIKE', impostor]].map(([id, address]) => ({ type: 'token', id, attributes: { address, symbol: 'SAME' } }));
const market = (s = start, close = 100, volume = 10, b = base, q = quote) => ({
  data: { attributes: { ohlcv_list: [[s, 100, 100, 100, close, volume]] } }, meta: { base: { address: b }, quote: { address: q } },
});
const candidate: PeerCandidate = { poolAddress: first, dex: 'Peer DEX', rank: 2 };

describe('same-pair peer comparison', () => {
  it('excludes actual, malformed, duplicate, future and look-alike pools; retains first two exact pairs', () => {
    const rows = [pool(actual), pool('invalid'), pool(third, 'B', 'Q', at(start + 1)), pool(third, 'B', 'LOOKALIKE'),
      pool(first, 'Q', 'B', at(start)), pool(first), pool(second), pool(third)];
    expect(parsePeerCandidates({ data: rows, included: [...included, { type: 'dex', id: 'venue', attributes: { name: 'Peer DEX' } }] }, actual, primary))
      .toEqual([{ poolAddress: first, dex: 'Peer DEX', rank: 4 }, { poolAddress: second, dex: 'Peer DEX', rank: 6 }]);
  });

  it('uses token addresses regardless of unrelated included metadata', () => {
    const withLongName = included.map(item => ({ ...item, attributes: { ...item.attributes, name: 'x'.repeat(101) } }));
    expect(parsePeerCandidates({ data: [pool(first)], included: withLongName }, actual, primary))
      .toEqual([{ poolAddress: first, dex: null, rank: 0 }]);
  });

  it('excludes a pool created even a microsecond after the reference interval starts', () => {
    const microsecondLater = at(start).replace('.000Z', '.000001Z');
    expect(parsePeerCandidates({ data: [pool(first, 'B', 'Q', microsecondLater), pool(second, 'B', 'Q', at(start))], included }, actual, primary))
      .toEqual([{ poolAddress: second, dex: null, rank: 1 }]);
  });

  it('treats null pool_created_at as absent and keeps candidate eligible in provider order', () => {
    expect(parsePeerCandidates({ data: [pool(first, 'B', 'Q', null), pool(second, 'B', 'Q', at(start))], included }, actual, primary))
      .toEqual([{ poolAddress: first, dex: null, rank: 0 }, { poolAddress: second, dex: null, rank: 1 }]);
  });

  it('distinguishes malformed discovery from a valid empty page', () => {
    expect(parsePeerCandidates({ data: [] }, actual, primary)).toEqual([]);
    expect(parsePeerCandidates({ data: 'broken' }, actual, primary)).toBeNull();
  });

  it('accepts only exact aligned, positive, verified quote-per-base data within the age window', () => {
    expect(alignedPeerClose(market(), primary)).toBe('100');
    for (const raw of [market(start - 60), market(start + 60), market(start, 100, 0), market(start, 0), market(start, 100, 10, quote, base)]) {
      expect(alignedPeerClose(raw, primary)).toBeNull();
    }
    expect(alignedPeerClose(market(), { ...primary, referenceAgeSec: 0 })).toBe('100');
    expect(alignedPeerClose(market(), { ...primary, referenceAgeSec: 300 })).toBe('100');
    expect(alignedPeerClose(market(), { ...primary, referenceAgeSec: 301 })).toBeNull();
    expect(alignedPeerClose(market(), { ...primary, referenceAgeSec: -1 })).toBeNull();
  });

  it('uses provider rank, not completion order or cheaper close', () => {
    expect(chooseQualifiedPeer([
      { status: 'qualified', candidate: { ...candidate, poolAddress: second, rank: 4 }, close: '102' },
      { status: 'qualified', candidate, close: '100' },
    ])).toEqual({ status: 'qualified', candidate, close: '100' });
  });

  it('keeps primary bps exact, flips only execution gaps for sells, and emits plain decimals', () => {
    expect(buildPoolComparison(trade, primary, candidate, '100')).toMatchObject({
      gapVsActualBps: primary.gapBps, gapVsPeerBps: '200', poolCloseDiffBps: '100',
      executedPrice: '102', actualPool: { close: '101', poolAddress: actual }, peerPool: { close: '100', poolAddress: first },
    });
    expect(buildPoolComparison(trade, { ...primary, direction: 'sell_base', gapBps: `-${primary.gapBps}` }, candidate, '100'))
      .toMatchObject({ gapVsActualBps: `-${primary.gapBps}`, gapVsPeerBps: '-200', poolCloseDiffBps: '100' });
    const recurring = buildPoolComparison(trade, primary, candidate, '99');
    expect(recurring?.gapVsPeerBps).toMatch(/^303\.030303\d+$/);
    expect(recurring?.gapVsPeerBps.length).toBeLessThanOrEqual(80);
  });
});

describe('same-pair peer comparison v2 (T024)', () => {
  it('caps candidates at 3 for v2 while excluding executed pool', () => {
    const fourth = key(19);
    const rows = [pool(actual), pool(first), pool(second), pool(third), pool(fourth)];
    expect(parsePeerCandidates({ data: rows, included }, actual, primary, 3)?.map((c) => c.poolAddress)).toEqual([first, second, third]);
    expect(parsePeerCandidates({ data: rows, included }, actual, primary)?.map((c) => c.poolAddress)).toEqual([first, second]);
  });

  it('selects highest close for sell_base and lowest close for buy_base, breaking ties by provider order with tie count', () => {
    const cand1: PeerCandidate = { poolAddress: first, dex: 'Orca', rank: 0 };
    const cand2: PeerCandidate = { poolAddress: second, dex: 'Raydium', rank: 1 };
    const cand3: PeerCandidate = { poolAddress: third, dex: 'Meteora', rank: 2 };

    // buy_base -> lowest wins
    const buyBest = chooseMostFavorablePeer([
      { status: 'qualified', candidate: cand1, close: '101' },
      { status: 'qualified', candidate: cand2, close: '98.5' },
      { status: 'failed' },
    ], 'buy_base');
    expect(buyBest).toEqual({
      selected: { status: 'qualified', candidate: cand2, close: '98.5' },
      outcome: 'best',
      alternativesTiedAtBest: 1,
      qualifiedCount: 2,
      failedCount: 1,
    });

    // sell_base -> highest wins
    const sellBest = chooseMostFavorablePeer([
      { status: 'qualified', candidate: cand1, close: '101' },
      { status: 'qualified', candidate: cand2, close: '104.5' },
      { status: 'not_aligned' },
    ], 'sell_base');
    expect(sellBest).toEqual({
      selected: { status: 'qualified', candidate: cand2, close: '104.5' },
      outcome: 'best',
      alternativesTiedAtBest: 1,
      qualifiedCount: 2,
      failedCount: 0,
    });

    // 3 qualified, 2 tied at best (exact decimal equality 99.5 vs 99.50) -> tie with alternativesTiedAtBest: 2
    const tied = chooseMostFavorablePeer([
      { status: 'qualified', candidate: cand1, close: '100' },
      { status: 'qualified', candidate: cand3, close: '99.50' },
      { status: 'qualified', candidate: cand2, close: '99.5' },
    ], 'buy_base');
    expect(tied).toEqual({
      selected: { status: 'qualified', candidate: cand2, close: '99.5' },
      outcome: 'tie',
      alternativesTiedAtBest: 2,
      qualifiedCount: 3,
      failedCount: 0,
    });

    // 1 qualified + 1 failed + 1 skipped -> only with alternativesTiedAtBest: 1, failedCount: 2
    const only = chooseMostFavorablePeer([
      { status: 'failed' },
      { status: 'qualified', candidate: cand2, close: '99' },
      { status: 'skipped' },
    ], 'buy_base');
    expect(only).toEqual({
      selected: { status: 'qualified', candidate: cand2, close: '99' },
      outcome: 'only',
      alternativesTiedAtBest: 1,
      qualifiedCount: 1,
      failedCount: 2,
    });
  });

  it('computes actualVsAlternative accurately for buy_base and sell_base', () => {
    const common = {
      trade,
      primary,
      peer: candidate,
      candidatesConsidered: 3,
      candidatesQualified: 2,
      alternativesFailed: 1,
      alternativeOutcome: 'best' as const,
      alternativesTiedAtBest: 1,
    };
    // primary.referencePrice = 101; buy_base: lower is more favorable
    expect(buildPoolComparisonV2({ ...common, peerClose: '102' })?.actualVsAlternative).toBe('more_favorable');
    expect(buildPoolComparisonV2({ ...common, peerClose: '101.0' })?.actualVsAlternative).toBe('equal');
    expect(buildPoolComparisonV2({ ...common, peerClose: '100' })?.actualVsAlternative).toBe('less_favorable');

    // sell_base: higher is more favorable
    const sellPrimary = { ...primary, direction: 'sell_base' as const, gapBps: `-${primary.gapBps}` };
    expect(buildPoolComparisonV2({ ...common, primary: sellPrimary, peerClose: '100' })?.actualVsAlternative).toBe('more_favorable');
    expect(buildPoolComparisonV2({ ...common, primary: sellPrimary, peerClose: '101' })?.actualVsAlternative).toBe('equal');
    expect(buildPoolComparisonV2({ ...common, primary: sellPrimary, peerClose: '102' })?.actualVsAlternative).toBe('less_favorable');
  });

  it('classifies missing or mismatched peer OHLCV meta as failed in v2 (distinct from verified missing)', () => {
    const missingMeta = { data: { attributes: { ohlcv_list: [[start, 100, 100, 100, 100, 10]] } } };
    const swappedMeta = market(start, 100, 10, quote, base);
    const wrongMinute = market(start - 60, 100, 10, base, quote);

    expect(evaluatePeerCandleV2(candidate, missingMeta, primary)).toEqual({ status: 'failed' });
    expect(evaluatePeerCandleV2(candidate, swappedMeta, primary)).toEqual({ status: 'failed' });
    expect(evaluatePeerCandleV2(candidate, wrongMinute, primary)).toEqual({ status: 'not_aligned' });
    expect(evaluatePeerCandleV2(candidate, market(), primary)).toEqual({ status: 'qualified', candidate, close: '100' });
  });
});

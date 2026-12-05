import { describe, expect, it } from 'vitest';
import bs58 from 'bs58';
import type { components } from '../../../../apps/web/src/lib/api/schema';
import { alignedPeerClose, buildPoolComparison, chooseQualifiedPeer, parsePeerCandidates, type PeerCandidate } from '../../src/domain/poolComparison';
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

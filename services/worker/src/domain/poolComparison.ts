import { z } from 'zod';
import type { components } from '../../../../apps/web/src/lib/api/schema';
import { isAddress } from './base58';
import { BenchmarkDecimal, serializeBenchmarkDecimal } from './benchmark';
import { parseNumericDecimal, parsePositiveDecimal } from './decimal';
import type { PoolTrade } from './normalize';

type PrimaryReference = components['schemas']['AvailableAnalysis'];
type AvailableComparison = components['schemas']['AvailablePoolComparison'];
export type PeerCandidate = { poolAddress: string; dex: string | null; rank: number };
type QualifiedPeer = { status: 'qualified'; candidate: PeerCandidate; close: string };
export type PeerOutcome = QualifiedPeer | { status: 'not_aligned' | 'failed' | 'skipped' };

const address = z.custom<string>(isAddress);
const page = z.object({ data: z.array(z.unknown()), included: z.array(z.unknown()).optional() });
const resource = z.discriminatedUnion('type', [
  z.object({ type: z.literal('token'), id: z.string(), attributes: z.object({ address }) }),
  z.object({ type: z.literal('dex'), id: z.string(), attributes: z.object({ name: z.string().max(100) }) }),
]);
const relationship = z.object({ data: z.object({ type: z.string(), id: z.string() }) });
const candidate = z.object({
  attributes: z.object({ address, pool_created_at: z.iso.datetime({ offset: true }).nullish() }),
  relationships: z.object({ base_token: relationship, quote_token: relationship, dex: z.unknown().optional() }),
});
const market = z.object({ data: z.object({ attributes: z.object({ ohlcv_list: z.array(z.unknown()) }) }), meta: z.unknown().optional() });
const pair = z.object({ base: z.object({ address }), quote: z.object({ address }) });
const candle = z.tuple([z.number().int(), z.number(), z.number(), z.number(), z.number(), z.number()]);

export function parsePeerCandidates(raw: unknown, actualPool: string, primary: PrimaryReference): PeerCandidate[] | null {
  const parsed = page.safeParse(raw);
  if (!parsed.success) return null;
  const { baseMint, quoteMint, referenceAt } = primary;
  const candleStart = Date.parse(referenceAt) - 60_000;
  if (!Number.isFinite(candleStart) || baseMint === quoteMint) return null;
  const tokens = new Map<string, string | null>();
  const venues = new Map<string, string>();
  for (const item of parsed.data.included ?? []) {
    const entry = resource.safeParse(item);
    if (!entry.success) continue;
    const { type, id, attributes } = entry.data;
    if (type === 'token') {
      const prior = tokens.get(id);
      tokens.set(id, prior === undefined || prior === attributes.address ? attributes.address : null);
    }
    else if (attributes.name && !venues.has(id)) venues.set(id, attributes.name);
  }
  const eligible: PeerCandidate[] = [];
  const seen = new Set([actualPool]);
  for (const [rank, item] of parsed.data.data.entries()) {
    const result = candidate.safeParse(item);
    if (!result.success) continue;
    const { attributes, relationships } = result.data;
    const poolAddress = attributes.address;
    if (seen.has(poolAddress)) continue;
    if (attributes.pool_created_at) {
      const createdMs = Date.parse(attributes.pool_created_at);
      // Date.parse truncates sub-millisecond precision. At the cutoff, any dropped nonzero digit is later.
      const laterFraction = /\.\d{3}\d*[1-9]\d*(?:Z|[+-]\d{2}:\d{2})$/.test(attributes.pool_created_at);
      if (!Number.isFinite(createdMs) || createdMs > candleStart || (createdMs === candleStart && laterFraction)) continue;
    }
    const [base, quote] = [relationships.base_token, relationships.quote_token].map(({ data }) =>
      data.type === 'token' ? tokens.get(data.id) : undefined);
    if (!((base === baseMint && quote === quoteMint) || (base === quoteMint && quote === baseMint))) continue;
    const dex = relationship.safeParse(relationships.dex);
    eligible.push({ poolAddress, rank, dex: dex.success && dex.data.data.type === 'dex' ? venues.get(dex.data.data.id) ?? null : null });
    seen.add(poolAddress);
    if (eligible.length === 2) break;
  }
  return eligible;
}

export function hasPeerCandleEnvelope(raw: unknown): boolean {
  const parsed = market.safeParse(raw);
  if (!parsed.success) return false;
  const tuples = parsed.data.data.attributes.ohlcv_list.slice(0, 12);
  return tuples.length === 0 || tuples.some(tuple => {
    const parsed = candle.safeParse(tuple);
    return parsed.success && !!parseNumericDecimal(parsed.data[4]) && !!parseNumericDecimal(parsed.data[5]);
  });
}

export function alignedPeerClose(raw: unknown, primary: PrimaryReference): string | null {
  if (primary.referenceAgeSec < 0 || primary.referenceAgeSec > 300) return null;
  const parsed = market.safeParse(raw);
  if (!parsed.success) return null;
  const orientation = pair.safeParse(parsed.data.meta);
  if (!orientation.success || orientation.data.base.address !== primary.baseMint || orientation.data.quote.address !== primary.quoteMint) return null;
  const expectedStart = Date.parse(primary.referenceAt) / 1000 - 60;
  for (const tuple of parsed.data.data.attributes.ohlcv_list.slice(0, 12)) {
    const parsed = candle.safeParse(tuple);
    if (!parsed.success) continue;
    const [start, , , , rawClose, rawVolume] = parsed.data;
    const close = parseNumericDecimal(rawClose);
    const volume = parseNumericDecimal(rawVolume);
    if (start === expectedStart && close?.gt(0) && volume?.gt(0)) {
      // Rank aligned candles before applying the response Decimal length limit.
      // Provider numbers are finite JS numbers, so plain formatting stays bounded.
      return close.toFixed();
    }
  }
  return null;
}

export function chooseQualifiedPeer(outcomes: readonly PeerOutcome[]): QualifiedPeer | undefined {
  let chosen: QualifiedPeer | undefined;
  for (const outcome of outcomes) {
    if (outcome.status === 'qualified' && (!chosen || outcome.candidate.rank < chosen.candidate.rank)) chosen = outcome;
  }
  return chosen;
}

export function buildPoolComparison(trade: PoolTrade, primary: PrimaryReference, peer: PeerCandidate, peerClose: string): AvailableComparison | null {
  if (!trade.poolAddress || trade.poolAddress === peer.poolAddress) return null;
  const executionPrice = parsePositiveDecimal(primary.executedPrice);
  const actualPrice = parsePositiveDecimal(primary.referencePrice);
  const peerPrice = parsePositiveDecimal(peerClose);
  if (!executionPrice || !actualPrice || !peerPrice) return null;
  const execution = new BenchmarkDecimal(executionPrice);
  const actual = new BenchmarkDecimal(actualPrice);
  const gapVsPeerBps = serializeBenchmarkDecimal(execution.minus(peerPrice).times(primary.direction === 'buy_base' ? 10_000 : -10_000).div(peerPrice));
  const poolCloseDiffBps = serializeBenchmarkDecimal(actual.minus(peerPrice).times(10_000).div(peerPrice));
  if (gapVsPeerBps === null || poolCloseDiffBps === null) return null;
  return {
    status: 'available', methodology: 'same_pair_prior_close_v1', direction: primary.direction, baseMint: primary.baseMint, quoteMint: primary.quoteMint,
    referenceAt: primary.referenceAt, executedPrice: primary.executedPrice,
    actualPool: { poolAddress: trade.poolAddress, dex: trade.dex, close: primary.referencePrice },
    peerPool: { poolAddress: peer.poolAddress, dex: peer.dex, close: peerClose },
    gapVsActualBps: primary.gapBps, gapVsPeerBps, poolCloseDiffBps,
  };
}

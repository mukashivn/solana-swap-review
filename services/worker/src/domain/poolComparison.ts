import { z } from 'zod';
import type { components } from '../../../../apps/web/src/lib/api/schema';
import { isAddress } from './base58';
import { BenchmarkDecimal, serializeBenchmarkDecimal } from './benchmark';
import { parseNumericDecimal, parsePositiveDecimal } from './decimal';
import type { PoolTrade } from './normalize';

type PrimaryReference = components['schemas']['AvailableAnalysis'];
type AvailableComparison = components['schemas']['AvailablePoolComparison'];
type AvailableComparisonV2 = components['schemas']['AvailablePoolComparisonV2'];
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

export function parsePeerCandidates(
  raw: unknown,
  actualPool: string,
  primary: PrimaryReference,
  maxCandidates = 2,
): PeerCandidate[] | null {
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
    if (eligible.length === maxCandidates) break;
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

export function hasAlignedPeerMeta(raw: unknown, primary: PrimaryReference): boolean {
  const parsed = market.safeParse(raw);
  if (!parsed.success) return false;
  const orientation = pair.safeParse(parsed.data.meta);
  return (
    orientation.success &&
    orientation.data.base.address === primary.baseMint &&
    orientation.data.quote.address === primary.quoteMint
  );
}

/** Classifies a v2 peer OHLCV payload, treating missing or mismatched meta as failed rather than verified missing. */
export function evaluatePeerCandleV2(candidate: PeerCandidate, raw: unknown, primary: PrimaryReference): PeerOutcome {
  if (!hasPeerCandleEnvelope(raw) || !hasAlignedPeerMeta(raw, primary)) {
    return { status: 'failed' };
  }
  const close = alignedPeerClose(raw, primary);
  return close === null ? { status: 'not_aligned' } : { status: 'qualified', candidate, close };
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

export type MostFavorableSelection = {
  selected: QualifiedPeer | undefined;
  outcome: AvailableComparisonV2['alternativeOutcome'] | undefined;
  alternativesTiedAtBest: number;
  qualifiedCount: number;
  failedCount: number;
};

/** Selects the most favorable qualified alternative per direction; breaks ties by provider rank. */
export function chooseMostFavorablePeer(
  outcomes: readonly PeerOutcome[],
  direction: PrimaryReference['direction'],
): MostFavorableSelection {
  const failedCount = outcomes.filter((item) => item.status === 'failed' || item.status === 'skipped').length;
  const qualified = outcomes.filter((item): item is QualifiedPeer => item.status === 'qualified');
  const qualifiedCount = qualified.length;
  if (qualifiedCount === 0) {
    return { selected: undefined, outcome: undefined, alternativesTiedAtBest: 0, qualifiedCount: 0, failedCount };
  }

  let bestPrice: InstanceType<typeof BenchmarkDecimal> | undefined;
  let tied: QualifiedPeer[] = [];
  for (const item of qualified) {
    const price = parsePositiveDecimal(item.close);
    if (!price) continue;
    const dec = new BenchmarkDecimal(price);
    const isBetter = !bestPrice || (direction === 'sell_base' ? dec.gt(bestPrice) : dec.lt(bestPrice));
    if (isBetter) {
      bestPrice = dec;
      tied = [item];
    } else if (bestPrice && dec.eq(bestPrice)) {
      tied.push(item);
    }
  }

  if (tied.length === 0) {
    return { selected: undefined, outcome: undefined, alternativesTiedAtBest: 0, qualifiedCount: 0, failedCount };
  }

  tied.sort((a, b) => a.candidate.rank - b.candidate.rank);
  const selected = tied[0]!;
  const alternativesTiedAtBest = tied.length;
  const outcome: AvailableComparisonV2['alternativeOutcome'] =
    qualifiedCount === 1 ? 'only' : alternativesTiedAtBest >= 2 ? 'tie' : 'best';
  return { selected, outcome, alternativesTiedAtBest, qualifiedCount, failedCount };
}

export function buildPoolComparisonV2({
  trade,
  primary,
  peer,
  peerClose,
  candidatesConsidered,
  candidatesQualified,
  alternativesFailed,
  alternativeOutcome,
  alternativesTiedAtBest,
}: {
  trade: PoolTrade;
  primary: PrimaryReference;
  peer: PeerCandidate;
  peerClose: string;
  candidatesConsidered: number;
  candidatesQualified: number;
  alternativesFailed: number;
  alternativeOutcome: AvailableComparisonV2['alternativeOutcome'];
  alternativesTiedAtBest: number;
}): AvailableComparisonV2 | null {
  if (!trade.poolAddress || trade.poolAddress === peer.poolAddress) return null;
  const executionPrice = parsePositiveDecimal(primary.executedPrice);
  const actualPrice = parsePositiveDecimal(primary.referencePrice);
  const peerPrice = parsePositiveDecimal(peerClose);
  if (!executionPrice || !actualPrice || !peerPrice) return null;

  const execution = new BenchmarkDecimal(executionPrice);
  const actual = new BenchmarkDecimal(actualPrice);
  const peerDec = new BenchmarkDecimal(peerPrice);
  const gapVsPeerBps = serializeBenchmarkDecimal(
    execution.minus(peerDec).times(primary.direction === 'buy_base' ? 10_000 : -10_000).div(peerDec),
  );
  const poolCloseDiffBps = serializeBenchmarkDecimal(actual.minus(peerDec).times(10_000).div(peerDec));
  if (gapVsPeerBps === null || poolCloseDiffBps === null) return null;

  const actualVsAlternative: AvailableComparisonV2['actualVsAlternative'] = actual.eq(peerDec)
    ? 'equal'
    : primary.direction === 'sell_base'
      ? (actual.gt(peerDec) ? 'more_favorable' : 'less_favorable')
      : (actual.lt(peerDec) ? 'more_favorable' : 'less_favorable');

  return {
    status: 'available',
    methodology: 'same_pair_prior_close_v2',
    direction: primary.direction,
    baseMint: primary.baseMint,
    quoteMint: primary.quoteMint,
    referenceAt: primary.referenceAt,
    executedPrice: primary.executedPrice,
    actualPool: { poolAddress: trade.poolAddress, dex: trade.dex, close: primary.referencePrice },
    peerPool: { poolAddress: peer.poolAddress, dex: peer.dex, close: peerClose },
    gapVsActualBps: primary.gapBps,
    gapVsPeerBps,
    poolCloseDiffBps,
    candidatesConsidered,
    candidatesQualified,
    alternativesFailed,
    alternativeOutcome,
    alternativesTiedAtBest,
    actualVsAlternative,
  };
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

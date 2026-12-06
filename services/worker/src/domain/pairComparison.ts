import Decimal from 'decimal.js';
import { z } from 'zod';
import type { components } from '../../../../apps/web/src/lib/api/schema';
import { isAddress } from './base58';
import { parseDecimal, parseNumericDecimal, parsePositiveDecimal, serializeDecimal } from './decimal';
import type { Orientation, OrientationConfig } from './orientationMode';

export type PairComparisonRequest = components['schemas']['PairComparisonRequest'];
export type PairComparisonPool = components['schemas']['PairComparisonPool'];
export type PairComparisonResult = components['schemas']['PairComparisonResult'];
export type PairNotComparedPool = components['schemas']['PairNotComparedPool'];
export type PairDiscoveryScope = components['schemas']['PairDiscoveryScope'];

/** Maximum raw rows read from one discovery page before any admission decision. */
export const DISCOVERY_ROW_LIMIT = 20;
/** Maximum pools compared per request. */
export const SELECTION_LIMIT = 3;

export type SelectionOrder = 1 | 2 | 3;

/** Exact-pair pool found in discovery. Metrics are display-independent selection inputs only. */
export type PairCandidate = {
  poolAddress: string;
  dex: string | null;
  baseMint: string;
  quoteMint: string;
  reserveUsd: Decimal | null;
  volume24hUsd: Decimal | null;
  /** True when the same address appeared with a different ordered base/quote identity. */
  conflicted: boolean;
};

export type DiscoveredPairPool = {
  poolAddress: string;
  dex: string | null;
  baseMint: string;
  quoteMint: string;
  /** 1-based admission order among selected pools only. */
  selectionOrder: SelectionOrder;
};

export type ComparisonWindow = {
  requestedMinutes: 15 | 60;
  startSec: number;
  endSec: number;
  windowStart: string;
  windowEnd: string;
  minutes: number[];
};

export type PoolMinuteState = { directionSource?: PairComparisonPool['directionSource'] } & (
  | {
      poolAddress: string;
      dex: string | null;
      selectionOrder: SelectionOrder;
      status: 'compared';
      failureReason: null;
      minutesWithData: number;
      observations: ReadonlyMap<number, Decimal>;
    }
  | {
      poolAddress: string;
      dex: string | null;
      selectionOrder: SelectionOrder;
      status: 'failed' | 'skipped' | 'no_data';
      failureReason: 'UPSTREAM_ERROR' | 'ORIENTATION_UNVERIFIED' | 'DEADLINE' | null;
      minutesWithData: 0;
    });

export const pairComparisonRequestSchema = z
  .strictObject({
    sellMint: z.custom<string>(isAddress),
    buyMint: z.custom<string>(isAddress),
    windowMinutes: z.union([z.literal(15), z.literal(60)]),
  })
  .refine((value) => value.sellMint !== value.buyMint, {
    message: 'sellMint and buyMint must differ',
  });

const address = z.custom<string>(isAddress);
const page = z.object({ data: z.array(z.unknown()), included: z.array(z.unknown()).optional() });
const resource = z.discriminatedUnion('type', [
  z.object({ type: z.literal('token'), id: z.string(), attributes: z.object({ address }) }),
  z.object({ type: z.literal('dex'), id: z.string(), attributes: z.object({ name: z.string().max(100) }) }),
]);
const relationship = z.object({ data: z.object({ type: z.string(), id: z.string() }) });
const candidate = z.object({
  attributes: z.object({ address, reserve_in_usd: z.unknown().optional(), volume_usd: z.unknown().optional() }),
  relationships: z.object({ base_token: relationship, quote_token: relationship, dex: z.unknown().optional() }),
});

function metric(value: unknown): Decimal | null {
  const parsed = parseDecimal(value);
  return parsed && !parsed.isNegative() ? parsed : null;
}

function maxMetric(a: Decimal | null, b: Decimal | null): Decimal | null {
  if (!a) return b;
  if (!b) return a;
  return b.gt(a) ? b : a;
}

/**
 * Reads at most {@link DISCOVERY_ROW_LIMIT} raw rows from one discovery page, keeps exact {sellMint, buyMint}
 * pools, dedupes by case-sensitive address and merges consistent duplicates using the maximum valid metric.
 * An address seen with different ordered base/quote is quarantined (`conflicted`) with no metrics.
 */
export function parsePairCandidates(
  raw: unknown,
  sellMint: string,
  buyMint: string,
): { rowsScanned: number; candidates: PairCandidate[] } | null {
  if (!isAddress(sellMint) || !isAddress(buyMint) || sellMint === buyMint) return null;
  const parsed = page.safeParse(raw);
  if (!parsed.success) return null;

  const tokens = new Map<string, string | null>();
  const venues = new Map<string, string>();
  for (const item of parsed.data.included ?? []) {
    const entry = resource.safeParse(item);
    if (!entry.success) continue;
    const { type, id, attributes } = entry.data;
    if (type === 'token') {
      const prior = tokens.get(id);
      tokens.set(id, prior === undefined || prior === attributes.address ? attributes.address : null);
    } else if (attributes.name && !venues.has(id)) {
      venues.set(id, attributes.name);
    }
  }

  const rows = parsed.data.data.slice(0, DISCOVERY_ROW_LIMIT);
  const byAddress = new Map<string, PairCandidate & { identities: Set<string>; matched: boolean }>();
  for (const item of rows) {
    const row = candidate.safeParse(item);
    if (!row.success) continue;
    const { attributes, relationships } = row.data;
    const baseMint = relationships.base_token.data.type === 'token' ? tokens.get(relationships.base_token.data.id) : undefined;
    const quoteMint = relationships.quote_token.data.type === 'token' ? tokens.get(relationships.quote_token.data.id) : undefined;
    if (!baseMint || !quoteMint) continue;
    const matchesPair = (baseMint === sellMint && quoteMint === buyMint) || (baseMint === buyMint && quoteMint === sellMint);
    const identity = `${baseMint}|${quoteMint}`;

    const prior = byAddress.get(attributes.address);
    if (prior) {
      prior.identities.add(identity);
      if (matchesPair) {
        prior.matched = true;
        prior.reserveUsd = maxMetric(prior.reserveUsd, metric(attributes.reserve_in_usd));
        prior.volume24hUsd = maxMetric(prior.volume24hUsd, metric(attributes.volume_usd && typeof attributes.volume_usd === 'object' ? (attributes.volume_usd as { h24?: unknown }).h24 : undefined));
      }
      continue;
    }

    const dexRel = relationship.safeParse(relationships.dex);
    const dex = dexRel.success && dexRel.data.data.type === 'dex' ? venues.get(dexRel.data.data.id) ?? null : null;
    const volume = attributes.volume_usd && typeof attributes.volume_usd === 'object' ? (attributes.volume_usd as { h24?: unknown }).h24 : undefined;
    byAddress.set(attributes.address, {
      poolAddress: attributes.address,
      dex,
      baseMint,
      quoteMint,
      reserveUsd: matchesPair ? metric(attributes.reserve_in_usd) : null,
      volume24hUsd: matchesPair ? metric(volume) : null,
      conflicted: false,
      identities: new Set([identity]),
      matched: matchesPair,
    });
  }

  const candidates: PairCandidate[] = [];
  for (const entry of byAddress.values()) {
    if (!entry.matched) continue;
    const conflicted = entry.identities.size > 1;
    candidates.push({
      poolAddress: entry.poolAddress,
      dex: entry.dex,
      baseMint: entry.baseMint,
      quoteMint: entry.quoteMint,
      reserveUsd: conflicted ? null : entry.reserveUsd,
      volume24hUsd: conflicted ? null : entry.volume24hUsd,
      conflicted,
    });
  }
  return { rowsScanned: rows.length, candidates };
}

/**
 * Merges candidates from the sell-side and buy-side searches by case-sensitive pool address.
 * Metrics keep the maximum valid value; the same address with a different ordered base/quote is quarantined.
 */
export function mergePairCandidates(...sets: readonly (readonly PairCandidate[])[]): PairCandidate[] {
  const merged = new Map<string, PairCandidate>();
  for (const set of sets) {
    for (const item of set) {
      const prior = merged.get(item.poolAddress);
      if (!prior) {
        merged.set(item.poolAddress, { ...item });
        continue;
      }
      const conflicted = prior.conflicted || item.conflicted || prior.baseMint !== item.baseMint || prior.quoteMint !== item.quoteMint;
      merged.set(item.poolAddress, {
        ...prior,
        dex: prior.dex ?? item.dex,
        conflicted,
        reserveUsd: conflicted ? null : maxMetric(prior.reserveUsd, item.reserveUsd),
        volume24hUsd: conflicted ? null : maxMetric(prior.volume24hUsd, item.volume24hUsd),
      });
    }
  }
  return [...merged.values()];
}

function compareMetricDesc(a: Decimal | null, b: Decimal | null): number {
  if (a && b) return a.eq(b) ? 0 : a.gt(b) ? -1 : 1;
  if (a) return -1;
  if (b) return 1;
  return 0;
}

export function compareCandidates(a: PairCandidate, b: PairCandidate): number {
  return (
    compareMetricDesc(a.reserveUsd, b.reserveUsd) ||
    compareMetricDesc(a.volume24hUsd, b.volume24hUsd) ||
    (a.poolAddress < b.poolAddress ? -1 : a.poolAddress > b.poolAddress ? 1 : 0)
  );
}

/**
 * Verified-direction pools first (reserve, then 24h volume, missing last, then address), up to
 * {@link SELECTION_LIMIT}. Everything else is disclosed with a reason, never silently dropped or ranked.
 */
export function selectPairPools(
  candidates: readonly PairCandidate[],
  sellMint: string,
  registry: OrientationRegistry = PAIR_ORIENTATION_MODES,
): { selected: DiscoveredPairPool[]; notCompared: PairNotComparedPool[] } {
  const sorted = [...candidates].sort(compareCandidates);
  const verified: PairCandidate[] = [];
  const unverified: PairCandidate[] = [];
  for (const item of sorted) {
    if (!item.conflicted && orientationMode(item, sellMint, registry).mode !== 'unverified') verified.push(item);
    else unverified.push(item);
  }
  const selected = verified.slice(0, SELECTION_LIMIT).map(
    (item, index): DiscoveredPairPool => ({
      poolAddress: item.poolAddress,
      dex: item.dex,
      baseMint: item.baseMint,
      quoteMint: item.quoteMint,
      selectionOrder: (index + 1) as SelectionOrder,
    }),
  );
  const notCompared: PairNotComparedPool[] = [
    ...verified.slice(SELECTION_LIMIT).map((item) => ({ poolAddress: item.poolAddress, dex: item.dex, reason: 'SELECTION_CAP' as const })),
    ...unverified.map((item) => ({ poolAddress: item.poolAddress, dex: item.dex, reason: 'ORIENTATION_UNVERIFIED' as const })),
  ];
  return { selected, notCompared };
}

/** Computes the exact N-minute UTC closed-candle window `(end - 60*N, end]`. */
export function comparisonWindow(nowSec: number, windowMinutes: 15 | 60): ComparisonWindow {
  const endSec = Math.floor(nowSec / 60) * 60;
  const startSec = endSec - windowMinutes * 60;
  const minutes: number[] = [];
  for (let closeSec = startSec + 60; closeSec <= endSec; closeSec += 60) {
    minutes.push(closeSec);
  }
  return {
    requestedMinutes: windowMinutes,
    startSec,
    endSec,
    windowStart: new Date(startSec * 1000).toISOString(),
    windowEnd: new Date(endSec * 1000).toISOString(),
    minutes,
  };
}

export type MinuteLeadRanking = {
  commonMinutes: number;
  tieMinutes: number;
  minutesLed: Map<string, number>;
  ranks: Map<string, number>;
  latestClose: Map<string, string>;
  /** Latest closed UTC minute (epoch seconds) that every usable pool observed, if any. */
  latestCommonMinute: number | null;
};

/** Computes common minutes, tie minutes without lead credit, and dense co-ranks from decimal observations. */
export function rankMinuteLead(
  usablePools: readonly { poolAddress: string; selectionOrder: number; observations: ReadonlyMap<number, Decimal> }[],
  window: ComparisonWindow,
): MinuteLeadRanking {
  const minutesLed = new Map<string, number>();
  const ranks = new Map<string, number>();
  const latestClose = new Map<string, string>();
  for (const pool of usablePools) minutesLed.set(pool.poolAddress, 0);

  if (usablePools.length === 0) {
    return { commonMinutes: 0, tieMinutes: 0, minutesLed, ranks, latestClose, latestCommonMinute: null };
  }

  let commonMinutes = 0;
  let tieMinutes = 0;
  let lastCommonMinute: number | undefined;

  for (const minute of window.minutes) {
    if (!usablePools.every((pool) => pool.observations.has(minute))) continue;
    commonMinutes += 1;
    lastCommonMinute = minute;

    let bestRatio: Decimal | undefined;
    let leaders: string[] = [];
    for (const pool of usablePools) {
      const ratio = pool.observations.get(minute)!;
      if (!bestRatio || ratio.gt(bestRatio)) {
        bestRatio = ratio;
        leaders = [pool.poolAddress];
      } else if (ratio.eq(bestRatio)) {
        leaders.push(pool.poolAddress);
      }
    }

    if (leaders.length === 1) {
      const winner = leaders[0]!;
      minutesLed.set(winner, (minutesLed.get(winner) ?? 0) + 1);
    } else if (leaders.length >= 2) {
      tieMinutes += 1;
    }
  }

  if (lastCommonMinute !== undefined) {
    for (const pool of usablePools) {
      const ratio = pool.observations.get(lastCommonMinute);
      if (!ratio) continue;
      const serialized = serializeDecimal(ratio) ?? (parsePositiveDecimal(ratio.toFixed()) ? ratio.toFixed() : null);
      if (serialized) latestClose.set(pool.poolAddress, serialized);
    }
  }

  const ordered = [...usablePools].sort((a, b) => {
    const diff = (minutesLed.get(b.poolAddress) ?? 0) - (minutesLed.get(a.poolAddress) ?? 0);
    return diff !== 0 ? diff : a.selectionOrder - b.selectionOrder;
  });

  let currentRank = 0;
  let prevLed: number | undefined;
  for (const pool of ordered) {
    const led = minutesLed.get(pool.poolAddress) ?? 0;
    if (prevLed === undefined || led < prevLed) {
      currentRank += 1;
      prevLed = led;
    }
    ranks.set(pool.poolAddress, currentRank);
  }

  return { commonMinutes, tieMinutes, minutesLed, ranks, latestClose, latestCommonMinute: lastCommonMinute ?? null };
}

export type OrientationEntry = {
  pairKey: string;
  poolAddress: string;
  discoveryBaseMint: string;
  discoveryQuoteMint: string;
  orientation: Orientation;
  config: OrientationConfig;
};
export type OrientationRegistry = readonly OrientationEntry[];

export type PairObservationResult =
  | { status: 'compared'; observations: ReadonlyMap<number, Decimal> }
  | { status: 'no_data'; failureReason: null }
  | { status: 'failed'; failureReason: 'ORIENTATION_UNVERIFIED' | 'UPSTREAM_ERROR' };

const PairDecimal = Decimal.clone({ precision: 48 });
const ONE = new PairDecimal(1);

const WSOL_MINT = 'So11111111111111111111111111111111111111112';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

export function unorderedPairKey(mintA: string, mintB: string): string {
  return mintA < mintB ? `${mintA}|${mintB}` : `${mintB}|${mintA}`;
}

const SOL_USDC_PAIR_KEY = unorderedPairKey(WSOL_MINT, USDC_MINT);

/**
 * Verified per-(pair, pool, ordered discovery meta, sell orientation) modes
 * recorded by T002 in `specs/004-compare-pools-ux/notes/live-probe.md` (pinned minute 1796462700).
 * Only verified entries are present; any other pool, pair, or altered metadata returns `unverified`.
 */
export const PAIR_ORIENTATION_MODES: OrientationRegistry = [
  'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE', // Orca SOL/USDC
  '3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv', // Raydium CLMM SOL/USDC
  '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2', // Raydium AMM SOL/USDC
].flatMap((poolAddress): OrientationEntry[] => [
  {
    pairKey: SOL_USDC_PAIR_KEY,
    poolAddress,
    discoveryBaseMint: WSOL_MINT,
    discoveryQuoteMint: USDC_MINT,
    orientation: 'sell_is_base',
    config: { mode: 'mint', conversion: 'as_is' },
  },
  {
    pairKey: SOL_USDC_PAIR_KEY,
    poolAddress,
    discoveryBaseMint: WSOL_MINT,
    discoveryQuoteMint: USDC_MINT,
    orientation: 'sell_is_quote',
    config: { mode: 'base_literal' },
  },
]);

/** Looks up verified orientation mode strictly by exact pair, pool, ordered discovery metadata, and sell direction. */
export function orientationMode(
  pool: Pick<DiscoveredPairPool, 'poolAddress' | 'baseMint' | 'quoteMint'>,
  sellMint: string,
  registry: OrientationRegistry = PAIR_ORIENTATION_MODES,
): OrientationConfig {
  if (
    !isAddress(pool.poolAddress) ||
    !isAddress(pool.baseMint) ||
    !isAddress(pool.quoteMint) ||
    !isAddress(sellMint) ||
    pool.baseMint === pool.quoteMint
  ) {
    return { mode: 'unverified' };
  }

  let orientation: Orientation;
  if (sellMint === pool.baseMint) orientation = 'sell_is_base';
  else if (sellMint === pool.quoteMint) orientation = 'sell_is_quote';
  else return { mode: 'unverified' };

  const pairKey = unorderedPairKey(pool.baseMint, pool.quoteMint);
  const match = registry.find(
    (entry) =>
      entry.pairKey === pairKey &&
      entry.poolAddress === pool.poolAddress &&
      entry.discoveryBaseMint === pool.baseMint &&
      entry.discoveryQuoteMint === pool.quoteMint &&
      entry.orientation === orientation,
  );
  return match ? match.config : { mode: 'unverified' };
}

function toPositivePairDecimal(value: Decimal | string | number): Decimal | null {
  if (value instanceof Decimal) {
    if (!value.isFinite() || !value.gt(0)) return null;
    return new PairDecimal(value.toString());
  }
  if (typeof value === 'string') return parsePositiveDecimal(value);
  const num = parseNumericDecimal(value);
  return num?.gt(0) ? num : null;
}

/**
 * Normalizes a candle close to buy-per-sell strictly according to T002 probe-verified config
 * (`specs/004-compare-pools-ux/notes/live-probe.md`), never guessing from base/quote order alone.
 */
export function normalizeToBuyPerSell(
  close: Decimal | string | number,
  meta: { baseMint: string; quoteMint: string } | null | undefined,
  sellMint: string,
  buyMint: string,
  config: OrientationConfig,
): Decimal | null {
  if (config.mode === 'unverified') return null;
  if (
    !meta ||
    !isAddress(meta.baseMint) ||
    !isAddress(meta.quoteMint) ||
    !isAddress(sellMint) ||
    !isAddress(buyMint) ||
    meta.baseMint === meta.quoteMint ||
    sellMint === buyMint
  ) {
    return null;
  }

  const samePair =
    (meta.baseMint === sellMint && meta.quoteMint === buyMint) ||
    (meta.baseMint === buyMint && meta.quoteMint === sellMint);
  if (!samePair) return null;

  const closeDec = toPositivePairDecimal(close);
  if (!closeDec) return null;

  if (config.mode === 'mint') {
    return config.conversion === 'as_is' ? closeDec : ONE.div(closeDec);
  }

  // `base_literal`: response meta matches discovery base/quote; sell=base -> as-is, sell=quote -> 1/close.
  return sellMint === meta.baseMint ? closeDec : ONE.div(closeDec);
}

const ohlcvEnvelope = z.object({
  data: z.object({ attributes: z.object({ ohlcv_list: z.array(z.unknown()) }) }),
  meta: z.unknown().optional(),
});
const ohlcvMeta = z.object({ base: z.object({ address }), quote: z.object({ address }) });
const ohlcvTuple = z.tuple([z.number().int(), z.number(), z.number(), z.number(), z.number(), z.number()]);

/** Parses and normalizes OHLCV candles for one pool into `buy_per_sell` observations over the closed UTC window. */
export function pairObservations(
  raw: unknown,
  pool: DiscoveredPairPool,
  sellMint: string,
  buyMint: string,
  window: ComparisonWindow,
  config: OrientationConfig = orientationMode(pool, sellMint, PAIR_ORIENTATION_MODES),
): PairObservationResult {
  if (config.mode === 'unverified') {
    return { status: 'failed', failureReason: 'ORIENTATION_UNVERIFIED' };
  }

  const parsed = ohlcvEnvelope.safeParse(raw);
  if (!parsed.success) {
    return { status: 'failed', failureReason: 'UPSTREAM_ERROR' };
  }

  const metaParsed = ohlcvMeta.safeParse(parsed.data.meta);
  if (!metaParsed.success) {
    return { status: 'failed', failureReason: 'ORIENTATION_UNVERIFIED' };
  }

  const metaBase = metaParsed.data.base.address;
  const metaQuote = metaParsed.data.quote.address;
  if (metaBase !== pool.baseMint || metaQuote !== pool.quoteMint) {
    return { status: 'failed', failureReason: 'ORIENTATION_UNVERIFIED' };
  }

  const normalizedMeta = { baseMint: metaBase, quoteMint: metaQuote };
  const rawList = parsed.data.data.attributes.ohlcv_list.slice(0, window.requestedMinutes + 2);
  const observations = new Map<number, Decimal>();
  let validTuples = 0;

  for (const item of rawList) {
    const tuple = ohlcvTuple.safeParse(item);
    if (!tuple.success) continue;
    validTuples += 1;

    const [openSec, , , , rawClose, rawVolume] = tuple.data;
    const closeSec = openSec + 60;
    if (closeSec <= window.startSec || closeSec > window.endSec) continue;

    const volume = parseNumericDecimal(rawVolume);
    if (!volume || !volume.gt(0)) continue;

    const normalized = normalizeToBuyPerSell(rawClose, normalizedMeta, sellMint, buyMint, config);
    if (!normalized) continue;

    const existing = observations.get(closeSec);
    if (existing) {
      if (!existing.eq(normalized)) {
        return { status: 'failed', failureReason: 'UPSTREAM_ERROR' };
      }
      continue;
    }
    observations.set(closeSec, normalized);
  }

  if (rawList.length > 0 && validTuples === 0) {
    return { status: 'failed', failureReason: 'UPSTREAM_ERROR' };
  }

  return observations.size > 0
    ? { status: 'compared', observations }
    : { status: 'no_data', failureReason: null };
}

const utc = (sec: number) => new Date(sec * 1000).toISOString();

/** Exact same-minute closes, gap = max - close, every exact maximum flagged. Never rounded. */
function latestSharedSnapshot(
  usable: readonly Extract<PoolMinuteState, { status: 'compared' }>[],
  ranking: MinuteLeadRanking,
): PairComparisonResult['latestSharedMinute'] {
  const minute = ranking.latestCommonMinute;
  if (usable.length < 2 || minute === null) return null;
  const closes = usable.map((pool) => ({ poolAddress: pool.poolAddress, selectionOrder: pool.selectionOrder, close: pool.observations.get(minute)! }));
  const highest = closes.reduce((best, item) => (item.close.gt(best) ? item.close : best), closes[0]!.close);
  const pools = [...closes]
    .sort((a, b) => a.selectionOrder - b.selectionOrder)
    .map((item) => ({
      poolAddress: item.poolAddress,
      close: serializeDecimal(item.close),
      gapFromHighest: serializeDecimal(highest.minus(item.close)),
      isHighest: item.close.eq(highest),
    }));
  if (pools.some((pool) => pool.close === null || pool.gapFromHighest === null)) return null;
  return { closedAt: utc(minute), pools: pools as NonNullable<PairComparisonResult['latestSharedMinute']>['pools'] };
}

function singlePoolSnapshot(
  usable: readonly Extract<PoolMinuteState, { status: 'compared' }>[],
): PairComparisonResult['singlePoolClose'] {
  if (usable.length !== 1) return null;
  const only = usable[0]!;
  let latest: number | null = null;
  for (const minute of only.observations.keys()) if (latest === null || minute > latest) latest = minute;
  if (latest === null) return null;
  const close = serializeDecimal(only.observations.get(latest)!);
  return close === null ? null : { poolAddress: only.poolAddress, closedAt: utc(latest), close };
}

/** Builds the canonical PairComparisonResult DTO enforcing status derivation and ranking invariants. */
export function buildPairResult({
  sellMint,
  buyMint,
  window,
  poolStates,
  notCompared = [],
  discovery,
}: {
  sellMint: string;
  buyMint: string;
  window: ComparisonWindow;
  poolStates: readonly PoolMinuteState[];
  notCompared?: readonly PairNotComparedPool[];
  discovery: PairDiscoveryScope;
}): PairComparisonResult {
  const minimumCommonMinutes: 8 | 30 = window.requestedMinutes === 15 ? 8 : 30;
  const usable = poolStates.filter((pool): pool is Extract<PoolMinuteState, { status: 'compared' }> => pool.status === 'compared');
  const poolsChecked = poolStates.length;
  const poolsCompared = usable.length;
  // Technical failures only: an unverified selected row or a selected pool with no candles is not a fetch error.
  const poolsFailed = poolStates.filter(
    (pool) => (pool.status === 'failed' || pool.status === 'skipped') && pool.failureReason !== 'ORIENTATION_UNVERIFIED',
  ).length;
  const allSelectedUsable = poolsCompared === poolsChecked;

  const ranking = rankMinuteLead(usable, window);
  const { commonMinutes } = ranking;

  let status: PairComparisonResult['status'];
  let insufficientReason: PairComparisonResult['insufficientReason'] = null;
  let ranked = false;

  if (poolsChecked === 0) {
    status = 'insufficient_data';
    // No match in the searched rows vs matches found but none with a verified price direction.
    insufficientReason = discovery.uniqueMatches === 0 ? 'NO_POOLS' : 'NO_VERIFIED_POOLS';
  } else if (poolsCompared === 0) {
    status = 'insufficient_data';
    insufficientReason = 'NO_USABLE_POOLS';
  } else if (poolsCompared === 1) {
    status = 'insufficient_data';
    insufficientReason = 'SINGLE_POOL';
  } else if (commonMinutes < minimumCommonMinutes) {
    status = 'insufficient_data';
    insufficientReason = 'LOW_COMMON_MINUTES';
  } else {
    ranked = true;
    status = allSelectedUsable ? 'available' : 'partial';
  }

  const pools: PairComparisonPool[] = poolStates.map((pool) => {
    const isCompared = pool.status === 'compared';
    return {
      poolAddress: pool.poolAddress,
      dex: pool.dex,
      selectionOrder: pool.selectionOrder,
      status: pool.status,
      ...(pool.directionSource ? { directionSource: pool.directionSource } : {}),
      failureReason: pool.failureReason,
      minutesWithData: pool.minutesWithData,
      minutesLed: ranked && isCompared ? (ranking.minutesLed.get(pool.poolAddress) ?? 0) : 0,
      rank: ranked && isCompared ? (ranking.ranks.get(pool.poolAddress) ?? null) : null,
    };
  });

  pools.sort((a, b) => {
    if (a.rank !== null && b.rank !== null) return a.rank !== b.rank ? a.rank - b.rank : a.selectionOrder - b.selectionOrder;
    if (a.rank !== null) return -1;
    if (b.rank !== null) return 1;
    return a.selectionOrder - b.selectionOrder;
  });

  return {
    status,
    methodology: 'pair_minute_lead_v1',
    sellMint,
    buyMint,
    priceUnit: 'buy_per_sell',
    windowStart: window.windowStart,
    windowEnd: window.windowEnd,
    requestedMinutes: window.requestedMinutes,
    commonMinutes,
    tieMinutes: ranked ? ranking.tieMinutes : 0,
    minimumCommonMinutes,
    poolsChecked,
    poolsCompared,
    poolsFailed,
    ranked,
    insufficientReason,
    pools,
    notCompared: [...notCompared],
    latestSharedMinute: latestSharedSnapshot(usable, ranking),
    singlePoolClose: singlePoolSnapshot(usable),
    discovery: { sides: discovery.sides.map((side) => ({ ...side })), uniqueMatches: discovery.uniqueMatches },
  };
}

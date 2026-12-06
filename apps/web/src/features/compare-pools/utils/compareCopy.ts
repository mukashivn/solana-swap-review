import type { PairComparisonResult } from '../../../lib/api/client';
import { shortenAddress } from '../../wallet-review/utils/address';

type PoolEntry = PairComparisonResult['pools'][number];

export const DISCLAIMER_COPY = 'Historical closing prices. Actual swap output depends on order size, fees and liquidity.';
export const NOT_RANKED_COPY = 'Not enough data to rank pools';
export const NO_POOL_FOUND_COPY = 'No matching pool found in the pool results searched';
export const NO_USABLE_DATA_COPY = 'Pools were found but none had usable price data in this window';

export function partialCopy(failedCount: number, unusableCount = 0): string {
  if (failedCount > 0) return `Partial comparison · ${failedCount} pool(s) could not be loaded`;
  return `Partial comparison · ${unusableCount} selected pool(s) had no comparable data`;
}

export function tieMinutesCopy(tieMinutes: number): string {
  return `${tieMinutes} minutes were tied`;
}

export function coverageCopy(result: PairComparisonResult): string {
  return `${result.commonMinutes} of ${result.requestedMinutes} minutes had data across all ${result.poolsCompared} pools`;
}

function poolDisplayName(pool: Pick<PoolEntry, 'dex' | 'poolAddress'>): string {
  return pool.dex ?? `Pool ${shortenAddress(pool.poolAddress)}`;
}

export function leaderCopy(result: PairComparisonResult): string {
  const leaders = result.pools.filter((pool) => pool.rank === 1);
  if (leaders.length === 0) return NOT_RANKED_COPY;
  if (leaders.length > 1) {
    const names = leaders.map(poolDisplayName).join(' and ');
    const led = leaders[0]!.minutesLed;
    return `${names} tied at ${led} of ${result.commonMinutes} comparable minutes`;
  }
  const top = leaders[0]!;
  return `${poolDisplayName(top)} led in ${top.minutesLed} of ${result.commonMinutes} comparable minutes`;
}

type Discovery = PairComparisonResult['discovery'];

export function rowsSearchedTotal(discovery: Discovery): number {
  return discovery.sides.reduce((sum, side) => sum + side.rowsSearched, 0);
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function searchedScopeCopy(discovery: Discovery): string {
  return `Searched ${plural(rowsSearchedTotal(discovery), 'pool result', 'pool results')}`;
}

/** Names a search side that could not be read, so an unreadable side is never mistaken for an empty one. */
export function unavailableSidesCopy(discovery: Discovery): string | null {
  const sides = discovery.sides.filter((side) => side.status === 'unavailable').map((side) => (side.side === 'buy' ? 'Buy' : 'Sell'));
  if (sides.length === 0) return null;
  return `${sides.join(' and ')}-side search was unavailable, so results may be incomplete. Try again.`;
}

export function noPoolsCopy(discovery: Discovery): string {
  const searched = rowsSearchedTotal(discovery);
  return `No matching pool in the ${searched} pool results searched`;
}

export const NO_POOLS_ACTION_COPY = 'Try the opposite direction or a different pair. This is not a statement about every pool on Solana.';
export const NO_VERIFIED_ACTION_COPY = 'The pools are listed below. Their price direction cannot be checked yet, so they are not ranked.';

export function noVerifiedCopy(discovery: Discovery): string {
  return `Found ${plural(discovery.uniqueMatches, 'matching pool', 'matching pools')}, none with a verified price direction yet`;
}

export function insufficientCopy(reason: PairComparisonResult['insufficientReason'], discovery?: Discovery): string {
  switch (reason) {
    case 'NO_POOLS':
      return discovery ? noPoolsCopy(discovery) : NO_POOL_FOUND_COPY;
    case 'NO_VERIFIED_POOLS':
      return discovery ? noVerifiedCopy(discovery) : 'Matching pools were found, none with a verified price direction yet';
    case 'NO_USABLE_POOLS':
      return NO_USABLE_DATA_COPY;
    case 'SINGLE_POOL':
      return 'One usable pool found for this pair. At least two comparable pools are needed to rank.';
    case 'LOW_COMMON_MINUTES':
    default:
      return NOT_RANKED_COPY;
  }
}

export function poolStatusCopy(pool: PoolEntry): string {
  if (pool.status === 'compared') return `Led in ${pool.minutesLed} min`;
  if (pool.status === 'no_data') return 'No candles in this window';
  if (pool.status === 'skipped' || pool.failureReason === 'DEADLINE') return 'Skipped (time budget exceeded)';
  if (pool.failureReason === 'ORIENTATION_UNVERIFIED') return 'Orientation unverified';
  return 'Upstream data unavailable';
}

function trimMinuteIso(iso: string): string {
  return iso.replace('T', ' ').replace(/:\d{2}(?:\.\d+)?Z$/, '');
}

export function formatUtcWindowRange(windowStart: string, windowEnd: string): string {
  return `(${trimMinuteIso(windowStart)}, ${trimMinuteIso(windowEnd)}] UTC`;
}

export const NOT_COMPARED_HEADING = 'Found, not compared';
export const NOT_COMPARED_INTRO = 'These pools match the pair but were left out of the ranking. They are not failed requests.';

type NotComparedReason = PairComparisonResult['notCompared'][number]['reason'];

export function hasRuntimeExclusions(result: PairComparisonResult): boolean {
  return result.notCompared.some(({ reason }) => reason !== 'ORIENTATION_UNVERIFIED' && reason !== 'SELECTION_CAP');
}

const NOT_COMPARED_REASONS: Record<NotComparedReason, string> = {
  ORIENTATION_UNVERIFIED: 'Price direction not verified for this pair',
  SELECTION_CAP: 'Only 3 pools are compared per request',
  NO_RECENT_SWAPS: 'No recent swaps to check',
  NEAR_PARITY: 'Price too close to 1:1',
  SWAPS_DISAGREE: 'Swaps disagree with price history',
  SWAP_PAIR_MISMATCH: 'Swaps do not match this pair',
  RUNTIME_SELECTION_CAP: 'Not checked: up to 3 pools compared',
  CHECK_SKIPPED: 'Check skipped, try again shortly',
  CHECK_UNAVAILABLE: 'Check unavailable',
};

export function notComparedReasonCopy(reason: NotComparedReason, requestedMinutes: PairComparisonResult['requestedMinutes']): string {
  const copy = NOT_COMPARED_REASONS[reason];
  return reason === 'NO_RECENT_SWAPS' && requestedMinutes === 15 ? `${copy}. Try a 60-minute window.` : copy;
}

export function directionSourceCopy(source: PoolEntry['directionSource']): string | null {
  if (source === 'recorded') return 'Direction from recorded evidence';
  if (source === 'recent_swaps') return 'Direction checked from recent swaps';
  return null;
}

export const FREQUENCY_HEADING = 'How often each pool led';
export const MAGNITUDE_HEADING = 'Price gap at the latest shared minute';
export const HISTORICAL_CLOSE_NOTE = 'Historical close, not a live quote. Actual swap output depends on order size, fees and liquidity.';
export const SINGLE_CLOSE_HEADING = 'Latest close of the only usable pool';
export const TIED_HIGHEST_COPY = 'Tied at the highest close';

export function formatUtcMinute(iso: string): string {
  return `${trimMinuteIso(iso)} UTC`;
}

export function gapCopy(gapFromHighest: string): string {
  return `${gapFromHighest} below highest`;
}

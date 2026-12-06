import Decimal from 'decimal.js';
import { z } from 'zod';
import type { PoolSwapSample } from '../providers/types';
import { parseNumericDecimal, parsePositiveDecimal } from './decimal';
import type { ComparisonWindow, DiscoveredPairPool } from './pairComparison';

type OrderedMints = Pick<DiscoveredPairPool, 'baseMint' | 'quoteMint'>;
type ClosedCandle = { low: Decimal; high: Decimal; close: Decimal };

export type RuntimeHistory =
  | { status: 'ready'; candles: ReadonlyMap<number, ClosedCandle> }
  | { status: 'no_data' }
  | { status: 'near_parity' }
  | { status: 'failed'; failureReason: 'UPSTREAM_ERROR' | 'ORIENTATION_UNVERIFIED' };

export type RuntimeDirectionVerdict = 'VERIFIED' | 'NO_RECENT_SWAPS' | 'SWAPS_DISAGREE' | 'SWAP_PAIR_MISMATCH';

const envelope = z.object({
  data: z.object({ attributes: z.object({ ohlcv_list: z.array(z.unknown()) }) }),
  meta: z.unknown().optional(),
});
const metadata = z.object({ base: z.object({ address: z.string() }), quote: z.object({ address: z.string() }) });
const tuple = z.tuple([z.number().int(), z.number(), z.number(), z.number(), z.number(), z.number()]);

/** Validate provider-ordered metadata and admit only usable closed, UTC-aligned candles. */
export function prepareRuntimeHistory(raw: unknown, pool: OrderedMints, window: ComparisonWindow): RuntimeHistory {
  const parsed = envelope.safeParse(raw);
  if (!parsed.success) return { status: 'failed', failureReason: 'UPSTREAM_ERROR' };
  const meta = metadata.safeParse(parsed.data.meta);
  if (!meta.success || meta.data.base.address !== pool.baseMint || meta.data.quote.address !== pool.quoteMint) {
    return { status: 'failed', failureReason: 'ORIENTATION_UNVERIFIED' };
  }

  const rows = parsed.data.data.attributes.ohlcv_list.slice(0, window.requestedMinutes + 2);
  const candles = new Map<number, ClosedCandle>();
  let validTuples = 0;
  let latestOpenSec = Number.NEGATIVE_INFINITY;
  for (const rawCandle of rows) {
    const candle = tuple.safeParse(rawCandle);
    if (!candle.success) continue;
    validTuples++;
    const [openSec, , rawHigh, rawLow, rawClose, rawVolume] = candle.data;
    if (openSec % 60 !== 0 || openSec < window.startSec || openSec + 60 > window.endSec) continue;
    const low = parseNumericDecimal(rawLow);
    const high = parseNumericDecimal(rawHigh);
    const close = parseNumericDecimal(rawClose);
    const volume = parseNumericDecimal(rawVolume);
    if (!low?.gt(0) || !high || !close || close.lt(low) || close.gt(high) || !volume?.gt(0)) continue;

    const existing = candles.get(openSec);
    if (existing && (!existing.low.eq(low) || !existing.high.eq(high) || !existing.close.eq(close))) {
      return { status: 'failed', failureReason: 'UPSTREAM_ERROR' };
    }
    candles.set(openSec, { low, high, close });
    latestOpenSec = Math.max(latestOpenSec, openSec);
  }
  if (rows.length && validTuples === 0) return { status: 'failed', failureReason: 'UPSTREAM_ERROR' };
  const latest = candles.get(latestOpenSec);
  if (!latest) return { status: 'no_data' };
  if (latest.close.gte('0.5') && latest.close.lte(2)) return { status: 'near_parity' };
  return { status: 'ready', candles };
}

// Cross-products contain a bounded 80-digit amount, at most 17 candle digits,
// and up to 4 tolerance digits. 120 digits preserve every product exactly.
const EvidenceDecimal = Decimal.clone({ precision: 120 });
const WIDEN_LOWER = '0.995';
const WIDEN_UPPER = '1.005';

/** Require every eligible same-minute swap to match direct only; never flip the hypothesis. */
export function verifyRuntimeDirection(
  history: Extract<RuntimeHistory, { status: 'ready' }>,
  pool: OrderedMints,
  swaps: readonly PoolSwapSample[],
): RuntimeDirectionVerdict {
  let matched = false;
  let disagreement = false;
  for (const swap of swaps) {
    if (swap.anomalous || !Number.isSafeInteger(swap.timestampMs)) continue;
    const openSec = Math.floor(swap.timestampMs / 60_000) * 60;
    const candle = history.candles.get(openSec);
    if (!candle) continue;
    const from = parsePositiveDecimal(swap.fromAmount);
    const to = parsePositiveDecimal(swap.toAmount);
    if (!from || !to) continue;

    const baseSold = swap.fromMint === pool.baseMint && swap.toMint === pool.quoteMint;
    const quoteSold = swap.fromMint === pool.quoteMint && swap.toMint === pool.baseMint;
    if (!baseSold && !quoteSold) return 'SWAP_PAIR_MISMATCH';
    matched = true;
    const base = new EvidenceDecimal(baseSold ? from : to);
    const quote = new EvidenceDecimal(baseSold ? to : from);

    // Direct [0.995 × low, 1.005 × high], reciprocal [0.995/high, 1.005/low].
    const direct = quote.gte(base.mul(candle.low).mul(WIDEN_LOWER)) &&
      quote.lte(base.mul(candle.high).mul(WIDEN_UPPER));
    const reciprocal = quote.mul(candle.high).gte(base.mul(WIDEN_LOWER)) &&
      quote.mul(candle.low).lte(base.mul(WIDEN_UPPER));
    if (!direct || reciprocal) disagreement = true;
  }
  if (disagreement) return 'SWAPS_DISAGREE';
  return matched ? 'VERIFIED' : 'NO_RECENT_SWAPS';
}

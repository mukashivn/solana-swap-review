import Decimal from 'decimal.js';
import { z } from 'zod';
import type { components } from '../../../../apps/web/src/lib/api/schema';
import { isAddress } from './base58';
import { parseNumericDecimal, parsePositiveDecimal, serializeDecimal } from './decimal';
import type { PoolTrade } from './normalize';

type Unavailable = components['schemas']['UnavailableAnalysis'];
export type Analysis = components['schemas']['AvailableAnalysis'] | Unavailable;
const marketSchema = z.object({ data: z.object({ attributes: z.object({ ohlcv_list: z.array(z.unknown()) }) }), meta: z.unknown().optional() });
const address = z.custom<string>(isAddress);
const pairSchema = z.object({ base: z.object({ address }), quote: z.object({ address }) });
const candleSchema = z.tuple([z.number().int(), z.number(), z.number(), z.number(), z.number(), z.number()]);

// Amounts and the checked reference have at most 80 characters each. Their
// product and its difference from the quote fit exactly before division.
export const BenchmarkDecimal = Decimal.clone({ precision: 512 });

export function serializeBenchmarkDecimal(value: Decimal): string | null {
  const exact = serializeDecimal(value);
  if (exact !== null) return exact;
  const fractionalPlaces = 80 - Number(value.isNegative()) - Math.max(1, value.e + 1) - 1;
  if (fractionalPlaces < 0) return null;
  const rounded = value.toDecimalPlaces(fractionalPlaces);
  return rounded.isZero() ? null : serializeDecimal(rounded);
}


export function unavailable(reason: Unavailable['reason']): Unavailable {
  return { status: 'unavailable', reason };
}

export function tradeUnixSeconds(trade: PoolTrade): number {
  return Math.floor(Date.parse(trade.occurredAt) / 1000);
}

export function computeBenchmark(trade: PoolTrade, raw: unknown, orientationVerified: boolean): Analysis {
  if (!trade.poolAddress) return unavailable('NO_POOL');
  if (!orientationVerified) return unavailable('UNSUPPORTED_PAIR');
  const market = marketSchema.safeParse(raw);
  if (!market.success) return unavailable('MARKET_DATA_UNAVAILABLE');
  const pair = pairSchema.safeParse(market.data.meta);
  if (!pair.success) return unavailable('UNSUPPORTED_PAIR');
  const { base: { address: baseMint }, quote: { address: quoteMint } } = pair.data;
  if (baseMint === quoteMint) return unavailable('UNSUPPORTED_PAIR');
  const isBuy = trade.tokenIn.mint === quoteMint && trade.tokenOut.mint === baseMint;
  const isSell = trade.tokenIn.mint === baseMint && trade.tokenOut.mint === quoteMint;
  if (!isBuy && !isSell) return unavailable('UNSUPPORTED_PAIR');

  const t = tradeUnixSeconds(trade);
  const tuples = market.data.data.attributes.ohlcv_list;
  let validTuples = 0;
  let reference: { end: number; age: number; close: NonNullable<ReturnType<typeof parseNumericDecimal>> } | undefined;
  for (const tuple of tuples.slice(0, 12)) {
    const candle = candleSchema.safeParse(tuple);
    if (!candle.success) continue;
    const [s, , , , rawClose, rawVolume] = candle.data;
    const close = parseNumericDecimal(rawClose);
    const volume = parseNumericDecimal(rawVolume);
    if (!close || !volume) continue;
    validTuples++;
    const end = s + 60;
    const age = t - end;
    if (age >= 0 && age <= 300 && close.gt(0) && volume.gt(0) && (!reference || end > reference.end)) {
      reference = { end, age, close };
    }
  }
  if (tuples.length && !validTuples) return unavailable('MARKET_DATA_UNAVAILABLE');
  if (!reference) return unavailable('NO_RECENT_PRE_TRADE_CANDLE');

  const quoteAmount = parsePositiveDecimal(isBuy ? trade.tokenIn.amount : trade.tokenOut.amount);
  const baseAmount = parsePositiveDecimal(isBuy ? trade.tokenOut.amount : trade.tokenIn.amount);
  if (!quoteAmount || !baseAmount) return unavailable('MARKET_DATA_UNAVAILABLE');
  const referencePrice = serializeDecimal(reference.close);
  if (!referencePrice) return unavailable('MARKET_DATA_UNAVAILABLE');

  const quote = new BenchmarkDecimal(quoteAmount);
  const base = new BenchmarkDecimal(baseAmount);
  const expectedQuote = base.times(referencePrice);
  const deviation = quote.minus(expectedQuote).times(isBuy ? 10_000 : -10_000).div(expectedQuote);
  const executedPrice = serializeBenchmarkDecimal(quote.div(base));
  const gapBps = serializeBenchmarkDecimal(deviation);
  if (!executedPrice || !gapBps) return unavailable('MARKET_DATA_UNAVAILABLE');
  return { status: 'available', methodology: 'prior_pool_1m_close_v1', direction: isBuy ? 'buy_base' : 'sell_base',
    baseMint, quoteMint, executedPrice, referencePrice, referenceAt: new Date(reference.end * 1000).toISOString(),
    referenceAgeSec: reference.age, gapBps };
}

import Decimal from 'decimal.js';
import type { AvailableAnalysis, PoolTrade } from '../types';

export function formatDecimal(value: string | Decimal): string {
  const plain = new Decimal(value).toSignificantDigits(6, Decimal.ROUND_HALF_UP).toFixed();
  const [integer, fraction] = plain.split('.');
  return `${integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${fraction ? `.${fraction}` : ''}`;
}

function formatSigned(value: string | Decimal, fractionDigits: number): string {
  const rounded = new Decimal(value).toDecimalPlaces(fractionDigits, Decimal.ROUND_HALF_UP);
  if (rounded.isZero()) return new Decimal(0).toFixed(fractionDigits);
  return `${rounded.isPositive() ? '+' : ''}${rounded.toFixed(fractionDigits)}`;
}

export const formatBps = (bps: string) => `${formatSigned(bps, 1)} bps`;
export const formatGapPercent = (bps: string) => `${formatSigned(new Decimal(bps).div(100), 3)}%`;

export function gapTone(bps: string) {
  // Match the visible one-decimal gap so a rounded 0.0 bps has neutral styling.
  const rounded = new Decimal(bps).toDecimalPlaces(1, Decimal.ROUND_HALF_UP);
  return rounded.isZero() ? 'neutral' : rounded.isPositive() ? 'worse' : 'better';
}

function utcFields(value: string | Date): string {
  return new Date(value).toISOString().replace('T', ' ').replace(/(?:\.000)?Z$/, '');
}

export const formatUtc = (value: string) => `${utcFields(value)} UTC`;
export const formatCandleInterval = (close: string) =>
  `[${utcFields(new Date(Date.parse(close) - 60_000))}, ${utcFields(close)}) UTC`;

export function buildFormulaBreakdown(trade: PoolTrade, analysis: AvailableAnalysis) {
  const buy = analysis.direction === 'buy_base';
  return {
    executionFormula: buy ? 'quote spent / base received' : 'quote received / base spent',
    quoteAmount: buy ? trade.tokenIn.amount : trade.tokenOut.amount,
    baseAmount: buy ? trade.tokenOut.amount : trade.tokenIn.amount,
    gapFormula: buy ? '(E / R − 1) × 10,000' : '(1 − E / R) × 10,000',
    executedPrice: analysis.executedPrice,
    referencePrice: analysis.referencePrice,
    candleInterval: formatCandleInterval(analysis.referenceAt),
    gapBps: formatBps(analysis.gapBps),
  };
}


export function formatUpdatedAgo(asOf: string, nowMs: number): string {
  const then = Date.parse(asOf);
  if (Number.isNaN(then)) return '';
  const seconds = Math.floor((nowMs - then) / 1000);
  if (seconds < 5) return 'Updated just now';
  if (seconds < 60) return `Updated ${seconds}s ago`;
  if (seconds < 3600) return `Updated ${Math.floor(seconds / 60)}m ago`;
  if (seconds < 172_800) return `Updated ${Math.floor(seconds / 3600)}h ago`;
  return `Updated ${Math.floor(seconds / 86_400)}d ago`;
}

// A product of two contract-bound decimals (up to 80 characters each) must not lose precision.
const DisplayDecimal = Decimal.clone({ precision: 170, rounding: Decimal.ROUND_HALF_UP });
export const roundDisplayGap = (gapBps: string) => new DisplayDecimal(gapBps).toDecimalPlaces(1);

export function displayComparison(gapBps: string, reportedVolumeUsd: string | null) {
  const gap = roundDisplayGap(gapBps);
  const percent = gap.div(100);
  const tone = gap.isZero() ? 'neutral' : gap.isPositive() ? 'worse' : 'better';
  const volume = reportedVolumeUsd === null ? null : new DisplayDecimal(reportedVolumeUsd);
  const magnitude = tone !== 'neutral' && volume?.gt(0) ? gap.abs().div(10_000).times(volume) : null;
  const usd = magnitude === null ? null : magnitude.lt('0.01') ? '<$0.01'
    : `$${magnitude.toFixed(2).replace(/\B(?=(\d{3})+\.)/g, ',')}`;
  return { tone, bps: `${formatSigned(gap, 1)} bps`, percent: `${formatSigned(percent, 3)}%`,
    absolutePercent: `${percent.abs().toFixed(3)}%`, usd, missingVolume: !volume?.gt(0) };
}

function formatAdaptivePercent(pct: Decimal): string {
  if (pct.isZero()) return '0';
  const rounded2 = pct.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  if (rounded2.gte('0.01')) {
    return rounded2.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
  }
  const sig = pct.toSignificantDigits(2, Decimal.ROUND_HALF_UP);
  if (sig.isZero()) return '0';
  return sig.toFixed();
}

export type RelativePriceSummary = {
  relation: 'above' | 'below' | 'equal';
  rowSentence: string;
  detailSentence: string;
};

/** Computes direction-aware above/below wording directly from executedPrice vs referenceClose (never gapBps sign). */
export function formatPriceRelativeSummary({
  executedPrice,
  referenceClose,
  dexLabel,
}: {
  executedPrice: string;
  referenceClose: string;
  dexLabel: string | null;
}): RelativePriceSummary {
  const executed = new DisplayDecimal(executedPrice);
  const reference = new DisplayDecimal(referenceClose);
  const target = dexLabel?.trim() ? `${dexLabel.trim()}'s prior close` : "this pool's prior close";
  const cmp = executed.cmp(reference);
  if (cmp === 0) {
    return {
      relation: 'equal',
      rowSentence: `Matched ${target}`,
      detailSentence: `Your fill price matched ${target}`,
    };
  }
  const relation: 'above' | 'below' = cmp > 0 ? 'above' : 'below';
  const pct = executed.minus(reference).abs().div(reference).times(100);
  const formatted = formatAdaptivePercent(pct);
  if (formatted === '0') {
    return {
      relation,
      rowSentence: `0% ${relation} ${target}`,
      detailSentence: `Your fill price was 0% ${relation} ${target}`,
    };
  }
  return {
    relation,
    rowSentence: `${formatted}% ${relation} ${target}`,
    detailSentence: `Your fill price was ${formatted}% ${relation} ${target}`,
  };
}

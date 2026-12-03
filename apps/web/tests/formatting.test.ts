import { describe, expect, it } from 'vitest';
import { buildFormulaBreakdown, formatBps, formatCandleInterval, formatDecimal, formatGapPercent, formatUtc } from '../src/features/wallet-review/utils/formatting';
import type { components } from '../src/lib/api/schema';

const trade = {
  id: 'trade-1', signature: '', occurredAt: '2026-01-02T03:04:56Z', poolAddress: null, dex: null,
  tokenIn: { mint: 'in', amount: '125.00001' }, tokenOut: { mint: 'out', amount: '5.00001' }, reportedVolumeUsd: null,
} satisfies components['schemas']['PoolTrade'];
const analysis = {
  status: 'available', methodology: 'prior_pool_1m_close_v1', direction: 'buy_base', baseMint: 'out', quoteMint: 'in',
  executedPrice: '25.0000025', referencePrice: '24.91', referenceAt: '2026-01-02T03:04:00Z', referenceAgeSec: 56, gapBps: '36.129366',
} satisfies components['schemas']['AvailableAnalysis'];

describe('review formatting', () => {
  it('keeps adaptive meaningful digits without converting small decimals to zero', () => {
    expect(formatDecimal('12.34567891')).toBe('12.3457');
    expect(formatDecimal('123456789012345.99')).toBe('123,457,000,000,000');
    expect(formatDecimal('0.000000000012345678')).toBe('0.0000000000123457');
    expect(formatDecimal('10000000000000000000000000')).toBe('10,000,000,000,000,000,000,000,000');
  });

  it('rounds bps and normalizes negative zero', () => {
    expect(formatBps('12.35')).toBe('+12.4 bps');
    expect(formatBps('-12.34')).toBe('-12.3 bps');
    expect(formatBps('-0.01')).toBe('0.0 bps');
    expect(formatGapPercent('12.35')).toBe('+0.124%');
    expect(formatGapPercent('-0.001')).toBe('0.000%');
  });

  it('renders UTC fill dates and half-open candle intervals across dates', () => {
    expect(formatUtc('2026-01-02T03:04:56Z')).toBe('2026-01-02 03:04:56 UTC');
    expect(formatCandleInterval('2026-01-02T00:00:00Z')).toBe('[2026-01-01 23:59:00, 2026-01-02 00:00:00) UTC');
  });

  it('preserves exact trade inputs, correct denominator, and direction-specific gap formula', () => {
    expect(buildFormulaBreakdown(trade, analysis)).toMatchObject({
      executionFormula: 'quote spent / base received', quoteAmount: '125.00001', baseAmount: '5.00001',
      gapFormula: '(E / R − 1) × 10,000', executedPrice: '25.0000025', referencePrice: '24.91',
      candleInterval: '[2026-01-02 03:03:00, 2026-01-02 03:04:00) UTC', gapBps: '+36.1 bps',
    });
    expect(buildFormulaBreakdown(trade, { ...analysis, direction: 'sell_base', baseMint: 'in', quoteMint: 'out' })).toMatchObject({
      executionFormula: 'quote received / base spent', quoteAmount: '5.00001', baseAmount: '125.00001', gapFormula: '(1 − E / R) × 10,000',
    });
  });
});

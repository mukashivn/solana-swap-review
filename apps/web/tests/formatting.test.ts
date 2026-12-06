import { describe, expect, it } from 'vitest';
import {
  buildFormulaBreakdown,
  displayComparison,
  formatBps,
  formatCandleInterval,
  formatDecimal,
  formatGapPercent,
  formatPriceRelativeSummary,
  formatUtc,
} from '../src/features/wallet-review/utils/formatting';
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


describe('actionable comparison', () => {
  it.each([
    ['0.049', '0.0 bps', '0.000%', 'neutral', null],
    ['-0.049', '0.0 bps', '0.000%', 'neutral', null],
    ['0.05', '+0.1 bps', '+0.001%', 'worse', '$0.01'],
    ['-0.05', '-0.1 bps', '-0.001%', 'better', '$0.01'],
  ])('renders one rounded gap for %s', (gap, bps, percent, tone, usd) => {
    expect(displayComparison(gap, '1000')).toMatchObject({ bps, percent, tone, usd });
  });
  it('suppresses unusable volumes and distinguishes sub-cent magnitudes', () => {
    for (const volume of [null, '0', '-100']) expect(displayComparison('24.19', volume).usd).toBeNull();
    expect(displayComparison('24.19', '1').usd).toBe('<$0.01');
    expect(displayComparison('24.19', '1000').usd).toBe('$2.42');
    expect(displayComparison('1' + '0'.repeat(79), '1' + '0'.repeat(79)).usd?.replaceAll(',', '')).toBe('$1' + '0'.repeat(154) + '.00');
  });
});

describe('direction-aware relative close summary (T037)', () => {
  it('computes above/below directly from executedPrice vs referenceClose, ignoring gapBps sign flip on sell legs', () => {
    // Regression: sell leg where executedPrice > referenceClose has negative gapBps (favorable), MUST still say "above"
    const sellHigher = formatPriceRelativeSummary({
      executedPrice: '101.55',
      referenceClose: '100',
      dexLabel: 'Byreal',
    });
    expect(sellHigher.relation).toBe('above');
    expect(sellHigher.rowSentence).toBe("1.55% above Byreal's prior close");
    expect(sellHigher.detailSentence).toBe("Your fill price was 1.55% above Byreal's prior close");

    // Buy leg where executedPrice < referenceClose
    const buyLower = formatPriceRelativeSummary({
      executedPrice: '98.97',
      referenceClose: '100',
      dexLabel: 'Meteora',
    });
    expect(buyLower.relation).toBe('below');
    expect(buyLower.rowSentence).toBe("1.03% below Meteora's prior close");
    expect(buyLower.detailSentence).toBe("Your fill price was 1.03% below Meteora's prior close");
  });

  it('handles equal prices and normalizes -0 without residual worse wording', () => {
    const equal = formatPriceRelativeSummary({
      executedPrice: '100.0',
      referenceClose: '100',
      dexLabel: 'Orca',
    });
    expect(equal.relation).toBe('equal');
    expect(equal.rowSentence).toBe("Matched Orca's prior close");
    expect(equal.detailSentence).toBe("Your fill price matched Orca's prior close");
    expect(equal.rowSentence).not.toMatch(/worse|better|-0/);

    const tinyDiff = formatPriceRelativeSummary({
      executedPrice: '99.99999',
      referenceClose: '100',
      dexLabel: null,
    });
    expect(tinyDiff.rowSentence).not.toContain('-0');
    expect(tinyDiff.rowSentence).toContain("this pool's prior close");
  });
});

import { Icon } from '../../../components/Icons';
import type { AvailableAnalysis, PoolTrade } from '../types';
import {
  buildFormulaBreakdown,
  displayComparison,
  formatDecimal,
  formatPriceRelativeSummary,
  formatUtc,
} from '../utils/formatting';
import { tokenLabel } from '../utils/tokenMetadata';
import { useTokenLabels } from './TokenName';

function PriceMetrics({ executed, reference, units }: { executed: string; reference: string; units: string }) {
  return (
    <dl className="price-metrics">
      <div><dt>Executed price</dt><dd className="mono">{executed}</dd><dd className="metric-unit">{units}</dd></div>
      <div><dt>Prior pool close</dt><dd className="mono">{reference}</dd><dd className="metric-unit">{units}</dd></div>
    </dl>
  );
}

export function PriceComparisonCard({ trade, analysis }: { trade: PoolTrade; analysis: AvailableAnalysis }) {
  const { tone, bps, usd, missingVolume } = displayComparison(analysis.gapBps, trade.reportedVolumeUsd);
  const relative = formatPriceRelativeSummary({
    executedPrice: analysis.executedPrice,
    referenceClose: analysis.referencePrice,
    dexLabel: trade.dex,
  });
  const label = tone === 'worse' ? 'Worse than prior close' : tone === 'better' ? 'Better than prior close' : 'Near prior close';
  const icon = tone === 'worse' ? 'trend-up' : tone === 'better' ? 'trend-down' : 'minus';
  const breakdown = buildFormulaBreakdown(trade, analysis);
  const labels = useTokenLabels();
  const base = tokenLabel(analysis.baseMint, labels);
  const quote = tokenLabel(analysis.quoteMint, labels);
  const units = `${quote} per ${base}`;

  return (
    <section className="comparison-card" aria-labelledby="comparison-title">
      <div className="comparison-hero">
        <h2 id="comparison-title">Estimated vs prior pool close</h2>
        <p className={`comparison-headline tone-${tone}`}>{relative.detailSentence}</p>
        <p className={`comparison-label tone-${tone}`}>
          <Icon name={icon} /> {label} <span className="muted mono text-sm">({bps})</span>
        </p>
      </div>
      <div className="comparison-summary">
        {usd && <p className="muted">Approximate USD difference: <strong className="mono">{usd}</strong>, based on reported trade volume and the prior pool close. Not a realized gain or loss.</p>}
        {!usd && missingVolume && <p className="muted">USD estimate unavailable: no positive reported volume for this trade.</p>}
      </div>
      <PriceMetrics executed={formatDecimal(analysis.executedPrice)} reference={formatDecimal(analysis.referencePrice)} units={units} />
      <dl className="timing-metrics">
        <div><dt>Fill time</dt><dd><time dateTime={trade.occurredAt}>{formatUtc(trade.occurredAt)}</time></dd></div>
        <div><dt>Reference close time</dt><dd><time dateTime={analysis.referenceAt}>{formatUtc(analysis.referenceAt)}</time></dd></div>
        <div><dt>Reference age</dt><dd>{analysis.referenceAgeSec} seconds</dd></div>
      </dl>
      <details className="methodology">
        <summary><Icon name="help" size={18} /> How this is calculated <Icon name="chevron-down" size={18} className="disclosure-icon" /></summary>
        <div className="methodology-body">
          <p><strong>{analysis.direction === 'buy_base' ? 'Buying' : 'Selling'} {base}</strong></p>
          <p className="mono">E = {breakdown.executionFormula} = {breakdown.quoteAmount} {quote} / {breakdown.baseAmount} {base} = {breakdown.executedPrice} {units}</p>
          <p className="mono">R = {breakdown.referencePrice} {units}</p>
          <p className="mono">Price gap = {breakdown.gapFormula} = {breakdown.gapBps}</p>
          <p>The reference uses the latest eligible one-minute candle from the same pool. It must have positive volume and a positive close, ending no more than 300 seconds before and never after the fill.</p>
          <p>Completed candle interval: <span className="mono">{breakdown.candleInterval}</span></p>
          <p className="muted">The prior pool close is a historical pool proxy, not a quote or guaranteed mid-price.</p>
        </div>
      </details>
    </section>
  );
}

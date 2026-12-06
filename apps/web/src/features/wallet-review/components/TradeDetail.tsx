import type { ReviewOutcome } from '../hooks/reviewRun';
import { reviewOutcomeLabel } from './ReviewPanel';
import { Icon } from '../../../components/Icons';
import type { AnalysisResult, LoadState, PoolTrade } from '../types';
import { formatUtc } from '../utils/formatting';
import { legSoldReceivedMints } from '../utils/legMints';
import { PriceComparisonCard } from './PriceComparisonCard';
import { PoolComparisonSection } from './PoolComparisonSection';
import type { PoolComparisonControl } from './PoolComparisonSection';
import { ProvenancePanel } from './ProvenancePanel';
import { StatusBanner } from './StatusBanner';
import { SwapAmounts } from './TradeList';
import { UnavailableCard } from './UnavailableCard';

type Props = {
  trade: PoolTrade;
  detail: LoadState<AnalysisResult>;
  reviewIssue?: ReviewOutcome;
  poolComparison?: PoolComparisonControl;
  isDesktop?: boolean;
  onCompareOverTime?: (sellMint: string, buyMint: string) => void;
  onBack: () => void;
  onRefresh: () => void;
  onRetry: () => void;
};

export function TradeDetail({ trade, detail, reviewIssue, poolComparison, isDesktop = true, onCompareOverTime, onBack, onRefresh, onRetry }: Props) {
  const displayedTrade = detail.status === 'success' ? detail.data.trade : trade;
  const { sellMint, buyMint } = legSoldReceivedMints(displayedTrade);
  return (
    <section className="trade-detail" aria-labelledby="detail-heading">
      <button type="button" onClick={onBack} className="button button-secondary mobile-back"><Icon name="arrow-back" size={18} /> Back to trades</button>
      <header className="detail-heading">
        <h1 id="detail-heading" tabIndex={-1}>Trade Detail</h1>
        <p><SwapAmounts trade={displayedTrade} /> {displayedTrade.dex && <span className="pill">{displayedTrade.dex}</span>}</p>
        {detail.status === 'error' && <p className="muted text-sm">Fill time: <time className="mono" dateTime={displayedTrade.occurredAt}>{formatUtc(displayedTrade.occurredAt)}</time></p>}
        {onCompareOverTime && (
          <div className="compare-over-time-wrap">
            <button
              type="button"
              className="button button-secondary"
              onClick={() => onCompareOverTime(sellMint, buyMint)}
            >
              Compare this pair over time
            </button>
          </div>
        )}
      </header>
      {detail.status === 'loading' && <StatusBanner state="loading" context="detail" />}
      {detail.status === 'error' && <StatusBanner state="error" error={detail.error} onRetry={onRetry} onRefresh={onRefresh} allowOfflineRetry={reviewIssue?.type === 'error' && reviewIssue.error.code === 'SERVICE_UNAVAILABLE'} />}
      {detail.status === 'success' && (detail.data.analysis.status === 'available'
        ? <>
          <PriceComparisonCard trade={displayedTrade} analysis={detail.data.analysis} />
          {poolComparison && <PoolComparisonSection key={displayedTrade.id} {...poolComparison} trade={displayedTrade} defaultExpanded={isDesktop} onRefresh={onRefresh} />}
        </>
        : <UnavailableCard trade={displayedTrade} reason={detail.data.analysis.reason} />)}
      {detail.status === 'idle' && reviewIssue && <div className="status-banner">
        <div><p>{reviewOutcomeLabel(reviewIssue)}</p>
          <button type="button" className="button button-secondary" onClick={onRetry}>Analyse this trade</button></div>
      </div>}
      {detail.status === 'success' && reviewIssue && detail.data.analysis.status === 'unavailable' && detail.data.analysis.reason === 'MARKET_DATA_UNAVAILABLE' &&
        <button type="button" className="button button-secondary" onClick={onRetry}>Retry</button>}
      <ProvenancePanel key={displayedTrade.id} trade={displayedTrade} />
    </section>
  );
}

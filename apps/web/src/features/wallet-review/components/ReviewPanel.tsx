import { Attribution } from '../../../components/Attribution';
import type { ReviewOutcome, ReviewRow, ReviewSnapshot } from '../hooks/reviewRun';
import { displayComparison, formatUtc } from '../utils/formatting';
import { SwapAmounts } from './TradeList';
import { unavailableReasons } from './UnavailableCard';

const reasons = {
  RATE_LIMITED: 'Rate limit reached.', UPSTREAM_THROTTLED: 'The data provider is busy.',
  MARKET_DATA_UNAVAILABLE: 'Pool market data is temporarily unavailable.',
  UPSTREAM_UNAVAILABLE: 'The data provider is temporarily unavailable.',
  SERVICE_UNAVAILABLE: 'Live analysis is currently offline.',
};

export function reviewOutcomeLabel(outcome: ReviewOutcome): string {
  switch (outcome.type) {
    case 'result': return outcome.data.analysis.status === 'available' ? 'Comparison available' : `Reference unavailable. ${unavailableReasons[outcome.data.analysis.reason]}`;
    case 'queued': return 'Waiting for comparison.';
    case 'in-flight': return 'Checking the prior pool close.';
    case 'timed-out': return 'Review timed out before this comparison finished.';
    case 'skipped': return `Not analysed. ${reasons[outcome.stop.code]}`;
    case 'error': return outcome.error.code === 'TRADE_NOT_FOUND' ? 'Trade no longer available in the recent window.'
      : outcome.error.code in reasons ? reasons[outcome.error.code as keyof typeof reasons] : 'Comparison request failed.';
  }
}

type Props = { snapshot?: ReviewSnapshot; onStart: () => void; onOpen: (row: ReviewRow, opener: HTMLButtonElement) => void };
export function ReviewPanel({ snapshot, onStart, onOpen }: Props) {
  const running = snapshot?.status === 'running';
  const completed = snapshot?.status === 'complete';
  const counts = { errors: 0, skipped: 0, timedOut: 0 };
  for (const {outcome} of snapshot?.rows ?? []) {
    if (outcome.type === 'error') counts.errors++;
    if (outcome.type === 'skipped') counts.skipped++;
    if (outcome.type === 'timed-out') counts.timedOut++;
  }
  const available = snapshot?.rows.some(({outcome}) => outcome.type === 'result' && outcome.data.analysis.status === 'available');
  function renderRow(row: ReviewRow, ranked = false) {
    const { trade, outcome } = row;
    const data = outcome.type === 'result' ? outcome.data : undefined;
    const comparison = data?.analysis.status === 'available' ? displayComparison(data.analysis.gapBps, data.trade.reportedVolumeUsd) : undefined;
    return <li key={trade.id} className="review-result">
      <button type="button" className="button button-secondary review-open" onClick={e => onOpen(row, e.currentTarget)}>
        <span className="sr-only">Inspect trade: </span><SwapAmounts trade={trade} />
        <time className="muted text-sm mono" dateTime={trade.occurredAt}>{formatUtc(trade.occurredAt)}</time>
      </button>
      <p>{comparison ? `${comparison.bps} vs prior pool close` : reviewOutcomeLabel(outcome)}
        {ranked && comparison?.usd && <span className="muted"> · Approx. {comparison.usd} based on reported volume</span>}</p>
      <a className="explorer-link text-sm" href={`https://explorer.solana.com/tx/${encodeURIComponent(trade.signature)}`}>
        Solana Explorer <span className="mono">{trade.signature}</span>
      </a>
    </li>;
  }
  return <section className="recent-review" aria-labelledby="review-heading">
    <h2 id="review-heading">Recent trade review</h2>
    <p className="muted text-sm">Compare sampled trades with their respective prior pool closes. This is not realized slippage.</p>
    <button type="button" className="button button-secondary" aria-disabled={running || undefined} onClick={() => { if (!running) onStart(); }}>Review up to 5 recent pool trades</button>
    <p role="status" className="text-sm">{running ? `Review in progress. ${snapshot.analysed} of ${snapshot.rows.length} analysed.` : completed ? `Review complete. ${snapshot.analysed} of ${snapshot.rows.length} analysed.` : ''}</p>
    {running && <div className="text-sm"><progress aria-label="Trades analysed" max={snapshot.rows.length} value={snapshot.analysed} /> <span>{snapshot.analysed} of {snapshot.rows.length} analysed</span></div>}
    {completed && <>
      <p className="muted text-sm">Errors: {counts.errors} · Skipped: {counts.skipped} · Timed out: {counts.timedOut}</p>
      {snapshot.stop && <p className="status-warning">Review stopped early. {reasons[snapshot.stop.code]} {snapshot.stop.retryAfterSeconds && `Wait ${snapshot.stop.retryAfterSeconds} seconds before retrying.`}</p>}
      {snapshot.timedOut && <p className="status-warning">Review reached its 25-second deadline.</p>}
      {snapshot.ranked.length > 0 ? <><h3>Largest adverse gaps in this sample</h3><ol aria-label="Ranked comparisons">
        {snapshot.ranked.map(result => {
          const row = snapshot.rows.find(item => item.trade.id === result.trade.id);
          return row ? renderRow(row, true) : null;
        })}
      </ol></> : <p>{available ? 'No available comparison in this sample shows an adverse gap at display precision.' : 'No comparison was available for this sample.'}</p>}
      <h3>Sample outcomes</h3>
      <ul role="list" aria-label="Sample outcomes">{snapshot.rows.map(row => renderRow(row))}</ul>
      <Attribution />
    </>}
  </section>;
}

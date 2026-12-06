import { useEffect, useState } from 'react';
import { Attribution } from '../../../components/Attribution';
import {
  legOutcomeState,
  type LegOutcomeState,
  type ReviewOutcome,
  type ReviewRow,
  type ReviewSnapshot,
} from '../hooks/reviewRun';
import { displayComparison, formatPriceRelativeSummary, formatUtc } from '../utils/formatting';
import { SwapAmounts } from './TradeList';
import { unavailableReasons } from './UnavailableCard';

const reasons = {
  RATE_LIMITED: 'Rate limit reached.',
  UPSTREAM_THROTTLED: 'The data provider is busy.',
  MARKET_DATA_UNAVAILABLE: 'Pool market data is temporarily unavailable.',
  UPSTREAM_UNAVAILABLE: 'The data provider is temporarily unavailable.',
  SERVICE_UNAVAILABLE: 'Live analysis is currently offline.',
};

const outcomeChipLabel: Record<LegOutcomeState, string> = {
  pending: 'pending',
  running: 'running',
  analysed: 'analysed',
  unavailable: 'unavailable',
  failed: 'failed',
  skipped: 'skipped',
};

export function reviewOutcomeLabel(outcome: ReviewOutcome): string {
  switch (outcome.type) {
    case 'result':
      return outcome.data.analysis.status === 'available'
        ? 'Comparison available'
        : `Reference unavailable. ${unavailableReasons[outcome.data.analysis.reason]}`;
    case 'queued':
      return 'Waiting for comparison.';
    case 'in-flight':
      return 'Checking the prior pool close.';
    case 'timed-out':
      return 'Review timed out before this comparison finished.';
    case 'skipped':
      return `Not analysed. ${reasons[outcome.stop.code]}`;
    case 'error':
      return outcome.error.code === 'TRADE_NOT_FOUND'
        ? 'Trade no longer available in the recent window.'
        : outcome.error.code in reasons
          ? reasons[outcome.error.code as keyof typeof reasons]
          : 'Comparison request failed.';
  }
}

type Props = {
  snapshot?: ReviewSnapshot;
  onStart: () => void;
  onRetryFailed?: () => void;
  onOpen: (row: ReviewRow, opener: HTMLButtonElement) => void;
};

export function ReviewPanel({ snapshot, onStart, onRetryFailed, onOpen }: Props) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const retryAfterUntil = snapshot?.retryAfterUntil;

  useEffect(() => {
    setNowMs(Date.now());
    if (!retryAfterUntil || Date.now() >= retryAfterUntil) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [retryAfterUntil]);

  const running = snapshot?.status === 'running';
  const settled = snapshot?.status === 'complete' || snapshot?.status === 'partial';
  const counts: Record<LegOutcomeState, number> = {
    pending: 0,
    running: 0,
    analysed: 0,
    unavailable: 0,
    failed: 0,
    skipped: 0,
  };
  for (const { outcome } of snapshot?.rows ?? []) {
    counts[legOutcomeState(outcome)] += 1;
  }
  const hasRetryable = counts.failed > 0 || counts.skipped > 0;
  const remainingWaitSec = retryAfterUntil && nowMs < retryAfterUntil
    ? Math.ceil((retryAfterUntil - nowMs) / 1000)
    : 0;
  const available = snapshot?.rows.some(({ outcome }) => outcome.type === 'result' && outcome.data.analysis.status === 'available');

  function renderRow(row: ReviewRow, ranked = false) {
    const { trade, outcome } = row;
    const legState = legOutcomeState(outcome);
    const data = outcome.type === 'result' ? outcome.data : undefined;
    const analysis = data?.analysis.status === 'available' ? data.analysis : undefined;
    const comparison = analysis ? displayComparison(analysis.gapBps, data!.trade.reportedVolumeUsd) : undefined;
    const relative = analysis
      ? formatPriceRelativeSummary({
          executedPrice: analysis.executedPrice,
          referenceClose: analysis.referencePrice,
          dexLabel: data!.trade.dex,
        })
      : undefined;

    return (
      <li key={trade.id} className="review-result">
        <div className="review-row-head">
          <SwapAmounts trade={trade} />
          <span className={`pill outcome-chip outcome-${legState}`}>{outcomeChipLabel[legState]}</span>
          <time className="muted text-sm mono" dateTime={trade.occurredAt}>{formatUtc(trade.occurredAt)}</time>
        </div>
        <p>
          {relative ? relative.rowSentence : reviewOutcomeLabel(outcome)}
          {ranked && comparison?.usd && <span className="muted"> · Approx. {comparison.usd} based on reported volume</span>}
        </p>
        <div className="review-row-actions">
          <button type="button" className="button button-secondary review-open" onClick={(e) => onOpen(row, e.currentTarget)}>
            Open review
          </button>
          <a className="explorer-link text-sm" href={`https://explorer.solana.com/tx/${encodeURIComponent(trade.signature)}`}>
            Solana Explorer <span className="mono">{trade.signature}</span>
          </a>
        </div>
      </li>
    );
  }

  return (
    <section className="recent-review" aria-labelledby="review-heading">
      <h2 id="review-heading">Recent trade review</h2>
      <p className="muted text-sm">Compare sampled trades with their respective prior pool closes. This is not realized slippage.</p>
      <div className="review-batch-actions">
        <button
          type="button"
          className="button button-secondary"
          aria-disabled={running || undefined}
          onClick={() => { if (!running) onStart(); }}
        >
          Review up to 5 recent pool trades
        </button>
        {settled && hasRetryable && onRetryFailed && (
          <button
            type="button"
            className="button button-secondary"
            disabled={remainingWaitSec > 0}
            onClick={onRetryFailed}
          >
            {remainingWaitSec > 0 ? `Retry failed reviews (${remainingWaitSec}s)` : 'Retry failed reviews'}
          </button>
        )}
      </div>
      <p role="status" className="text-sm">
        {running
          ? `Review running. ${snapshot.analysed} of ${snapshot.rows.length} settled.`
          : snapshot?.status === 'partial'
            ? `Review partial. ${counts.analysed} analysed · ${counts.unavailable} unavailable · ${counts.failed} failed · ${counts.skipped} skipped.`
            : snapshot?.status === 'complete'
              ? `Review complete. ${snapshot.analysed} of ${snapshot.rows.length} settled.`
              : ''}
      </p>
      {running && (
        <div className="text-sm">
          <progress aria-label="Trades analysed" max={snapshot.rows.length} value={snapshot.analysed} />{' '}
          <span>{snapshot.analysed} of {snapshot.rows.length} analysed</span>
        </div>
      )}
      {settled && (
        <>
          <p className="muted text-sm">
            Analysed: {counts.analysed} · Unavailable: {counts.unavailable} · Failed: {counts.failed} · Skipped: {counts.skipped}
          </p>
          {snapshot.stop && (
            <p className="status-warning">
              Review stopped early. {reasons[snapshot.stop.code]}
              {remainingWaitSec > 0
                ? ` Wait ${remainingWaitSec} ${remainingWaitSec === 1 ? 'second' : 'seconds'} before retrying.`
                : retryAfterUntil !== undefined
                  ? ' You can retry failed reviews now.'
                  : snapshot.stop.retryAfterSeconds
                    ? ` Wait ${snapshot.stop.retryAfterSeconds} ${snapshot.stop.retryAfterSeconds === 1 ? 'second' : 'seconds'} before retrying.`
                    : ''}
            </p>
          )}
          {snapshot.timedOut && <p className="status-warning">Review reached its 25-second deadline.</p>}
          {snapshot.ranked.length > 0 ? (
            <>
              <h3>Largest adverse gaps in this sample</h3>
              <ol aria-label="Ranked comparisons">
                {snapshot.ranked.map((result) => {
                  const row = snapshot.rows.find((item) => item.trade.id === result.trade.id);
                  return row ? renderRow(row, true) : null;
                })}
              </ol>
            </>
          ) : (
            <p>
              {available
                ? 'No available comparison in this sample shows an adverse gap at display precision.'
                : 'No comparison was available for this sample.'}
            </p>
          )}
          <h3>Sample outcomes</h3>
          <ul role="list" aria-label="Sample outcomes">
            {snapshot.rows.map((row) => renderRow(row))}
          </ul>
          <Attribution />
        </>
      )}
    </section>
  );
}

import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Attribution } from '../../../components/Attribution';
import { Icon } from '../../../components/Icons';
import type { AnalysisResult, PoolTrade, WalletTrades } from '../types';
import { formatBps, formatDecimal, formatUpdatedAgo, formatUtc, gapTone } from '../utils/formatting';
import { groupTrades } from '../utils/tradeGroups';
import { tokenLabel, tokenSymbol } from '../utils/tokenMetadata';
import { CopyIdentifier } from './CopyIdentifier';

export function SwapAmounts({ trade }: { trade: PoolTrade }) {
  return (
    <span className="swap-amounts mono">
      <span>{formatDecimal(trade.tokenIn.amount)} {tokenLabel(trade.tokenIn.mint)}</span>
      <span className="swap-arrow" aria-hidden="true">→</span><span className="sr-only"> exchanged for </span>
      <span>{formatDecimal(trade.tokenOut.amount)} {tokenLabel(trade.tokenOut.mint)}</span>
    </span>
  );
}

export function CoverageNotice({ coverage }: { coverage: WalletTrades['coverage'] }) {
  return (
    <div className="coverage-notice" id="trade-coverage">
      <p><Icon name="info" size={16} /> 7-day coverage</p>
      <p>CoinGecko-indexed pool trades only, not complete wallet history.</p>
      <p>Swaps on venues or pools CoinGecko does not index will not appear.</p>
      <p>As of <time dateTime={coverage.asOf}>{formatUtc(coverage.asOf)}</time></p>
      {coverage.capped && <p>Showing up to the 30 most recent indexed trades.</p>}
      {coverage.warnings.includes('ROWS_SKIPPED') && <p className="status-warning">Some indexed rows were skipped because their data could not be verified.</p>}
      {coverage.warnings.includes('SEARCH_PARTIAL') && <p className="status-warning">Search was partial. Some indexed trades may be missing.</p>}
      <Attribution />
    </div>
  );
}

function UpdatedAgo({ asOf }: { asOf: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(timer);
  }, [asOf]);
  const label = formatUpdatedAgo(asOf, now);
  // Not a live region: a ticking label would be announced every few seconds.
  return label ? <time className="updated-ago muted" dateTime={asOf} title={formatUtc(asOf)}>{label}</time> : null;
}

type Props = {
  data: WalletTrades;
  inspected: ReadonlyMap<string, AnalysisResult>;
  activeId?: string;
  onSelect: (trade: PoolTrade, row: HTMLDivElement) => void;
  onRefresh?: () => void;
};

export function TradeList({ data, inspected, activeId, onSelect, onRefresh }: Props) {
  const [focusedId, setFocusedId] = useState<string>();
  const listbox = useRef<HTMLDivElement>(null);
  const trades = data.trades;
  const groups = groupTrades(trades);
  const indexes = new Map(groups.flatMap(group => group.legs).map((trade, i) => [trade.id, i]));
  const unknownMints = [...new Set(trades.flatMap(trade => [trade.tokenIn.mint, trade.tokenOut.mint]))].filter(mint => !tokenSymbol(mint));
  const tabId = trades.some((trade) => trade.id === focusedId) ? focusedId : activeId ?? trades[0]?.id;

  function handleKeys(event: KeyboardEvent<HTMLDivElement>, trade: PoolTrade, index: number) {
    const options = listbox.current?.querySelectorAll<HTMLElement>('[role="option"]');
    let next: number;
    switch (event.key) {
      case 'ArrowDown': next = Math.min(index + 1, trades.length - 1); break;
      case 'ArrowUp': next = Math.max(index - 1, 0); break;
      case 'Home': next = 0; break;
      case 'End': next = trades.length - 1; break;
      case 'Enter':
      case ' ': event.preventDefault(); onSelect(trade, event.currentTarget); return;
      default: return;
    }
    event.preventDefault();
    options?.[next]?.focus();
  }

  return (
    <section className="trade-list" aria-labelledby="list-heading">
      <div className="list-heading">
        <h1 id="list-heading">Recent Pool Trades</h1>
        <div className="list-actions">
          <UpdatedAgo asOf={data.coverage.asOf} />
          <span className="pill">{trades.length} trades</span>
          {onRefresh && <button className="button button-secondary icon-button" type="button" onClick={onRefresh}
            aria-label="Refresh trades" title="Refresh trades"><Icon name="refresh" size={17} /></button>}
        </div>
      </div>
      <p className="muted list-subtitle">Select a pool trade to inspect its execution.</p>
      <div ref={listbox} role="listbox" aria-labelledby="list-heading" aria-describedby="trade-coverage" className="trade-options">
        {groups.map(({ signature, legs }) => {
          const shared = legs.length > 1;
          const options = legs.map(trade => {
            const analysis = inspected.get(trade.id)?.analysis;
            const tone = analysis?.status === 'available' ? gapTone(analysis.gapBps) : undefined;
            return (
              <div key={trade.id} className="trade-option" role="option" aria-selected={trade.id === activeId}
                tabIndex={trade.id === tabId ? 0 : -1} onFocus={() => setFocusedId(trade.id)}
                onClick={(event) => { event.currentTarget.focus(); onSelect(trade, event.currentTarget); }}
                onKeyDown={(event) => handleKeys(event, trade, indexes.get(trade.id) ?? 0)}>
                <div className="trade-meta">
                  <time className="mono" dateTime={trade.occurredAt}>{formatUtc(trade.occurredAt)}</time>
                  {trade.dex && <span className="pill">{trade.dex}</span>}
                </div>
                <SwapAmounts trade={trade} />
                <div className="trade-footer">
                  {shared && <span className="pill">Shared signature</span>}
                  {trade.reportedVolumeUsd !== null && <span className="muted">${formatDecimal(trade.reportedVolumeUsd)} USD</span>}
                  <span className={`inspect-cue${tone ? ` tone-${tone}` : ''}`}>
                    {analysis?.status === 'available' ? `Inspected · ${formatBps(analysis.gapBps)} · ${tone === 'better' ? 'Better' : tone === 'worse' ? 'Worse' : 'Matches reference'}`
                      : analysis?.status === 'unavailable' ? 'Inspected · Unavailable' : 'Inspect →'}
                  </span>
                </div>
              </div>
            );
          });
          return shared ? <div key={signature} className="trade-group" role="group" aria-label={`Transaction ${signature}, ${legs.length} legs`}>
            <p aria-hidden="true" className="trade-group-label">Transaction · {legs.length} legs</p>
            {options}
          </div> : options[0];
        })}
      </div>
      {unknownMints.length > 0 && <details className="mint-copy-list">
        <summary>Copy token mint addresses ({unknownMints.length})</summary>
        <ul>{unknownMints.map(mint => <li key={mint}><CopyIdentifier name={`mint ${tokenLabel(mint)}`} value={mint} /></li>)}</ul>
      </details>}
      <CoverageNotice coverage={data.coverage} />
    </section>
  );
}

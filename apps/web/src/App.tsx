import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Icon } from './components/Icons';
import { ReviewPanel } from './features/wallet-review/components/ReviewPanel';
import type { ReviewRow } from './features/wallet-review/hooks/reviewRun';
import { StatusBanner } from './features/wallet-review/components/StatusBanner';
import { TradeDetail } from './features/wallet-review/components/TradeDetail';
import { CoverageNotice, TradeList } from './features/wallet-review/components/TradeList';
import { WalletLookupForm } from './features/wallet-review/components/WalletLookupForm';
import { useWalletReview } from './features/wallet-review/hooks/useWalletReview';
import type { PoolTrade } from './features/wallet-review/types';
import { shortenAddress } from './features/wallet-review/utils/address';

const desktopQuery = '(min-width: 1024px)';
const getDesktop = () => window.matchMedia(desktopQuery).matches;
function subscribeDesktop(notify: () => void) {
  const media = window.matchMedia(desktopQuery);
  media.addEventListener('change', notify);
  return () => media.removeEventListener('change', notify);
}

export default function App() {
  const isDesktop = useSyncExternalStore(subscribeDesktop, getDesktop, () => false);
  const review = useWalletReview(isDesktop);
  const { walletAddress, lookup, activeTrade, detail } = review;
  const activeRow = useRef<HTMLElement | null>(null);
  const focusTarget = useRef<'detail' | 'row' | 'main' | null>(null);
  const main = useRef<HTMLElement>(null);
  const detailPane = useRef<HTMLDivElement>(null);
  const [lookupDraft, setLookupDraft] = useState('');
  const [isChanging, setChanging] = useState(false);
  const invalid = lookup.status === 'error' && lookup.error.code === 'INVALID_REQUEST';

  useLayoutEffect(() => {
    if (focusTarget.current === 'detail' && activeTrade) {
      // Mobile swaps the list for the detail view; start it at the top instead of the old list offset.
      window.scrollTo({ top: 0 });
      detailPane.current?.querySelector<HTMLElement>('#detail-heading')?.focus({ preventScroll: true });
      focusTarget.current = null;
    } else if (focusTarget.current === 'row' && !activeTrade) {
      activeRow.current?.focus({ preventScroll: true });
      activeRow.current?.scrollIntoView({ block: 'center' });
      focusTarget.current = null;
    } else if (focusTarget.current === 'main') {
      main.current?.focus();
      focusTarget.current = null;
    }
  });

  function load(address: string, refresh = false) {
    setLookupDraft(address);
    setChanging(false);
    focusTarget.current = 'main';
    void review.loadWallet(address, refresh);
  }

  function select(trade: PoolTrade, row: HTMLDivElement) {
    activeRow.current = row;
    if (!isDesktop) focusTarget.current = 'detail';
    // Desktop detail pane is sticky; reset its own scroll so each new result starts at the top.
    else detailPane.current?.scrollTo({ top: 0 });
    void review.selectTrade(trade);
  }

  function openSample(row: ReviewRow, opener: HTMLButtonElement) {
    activeRow.current = opener;
    if (!isDesktop) focusTarget.current = 'detail';
    else detailPane.current?.scrollTo({ top: 0 });
    review.openSample(row);
  }

  function back() {
    focusTarget.current = 'row';
    review.clearSelection();
  }

  const mobileDetail = !isDesktop && !!activeTrade;
  return (
    <>
      <a className="skip-link" href="#main-content">Skip to content</a>
      <header className="site-header">
        <div className="header-inner">
          <div className="brand"><span className="brand-icon"><Icon name="candlestick" size={21} /></span> <span>Solana Swap Review</span></div>
          {walletAddress && !invalid && <div className="wallet-strip">
            <div className="wallet-context">
              <span className="wallet-chip mono" title={walletAddress}><Icon name="wallet" size={16} /> {shortenAddress(walletAddress)}</span>
              <span className="wallet-lookback">7-day lookback</span>
            </div>
            <button className="button button-secondary change-wallet" type="button" onClick={() => { setChanging(true); review.closeWallet(); }}>Change wallet</button>
          </div>}
        </div>
      </header>
      <main id="main-content" className="main-shell" tabIndex={-1} ref={main}>
        {(lookup.status === 'idle' || invalid) && <WalletLookupForm onLookup={load} initialAddress={lookupDraft} serverError={invalid} autoFocus={isChanging || invalid} />}
        {lookup.status === 'loading' && <StatusBanner state="loading" context="lookup" />}
        {lookup.status === 'error' && !invalid && <StatusBanner state="error" error={lookup.error} onRetry={() => walletAddress && load(walletAddress)} />}
        {lookup.status === 'success' && (lookup.data.trades.length ? (
          <div className="review-grid">
            <div className="list-pane" hidden={mobileDetail}>
              <ReviewPanel snapshot={review.snapshot} onStart={review.reviewTrades} onOpen={openSample} />
              <TradeList key={lookup.data.walletAddress} data={lookup.data} inspected={review.inspected} activeId={activeTrade?.id} onSelect={select}
                onRefresh={() => load(lookup.data.walletAddress, true)} />
            </div>
            {activeTrade && <div className="detail-pane" ref={detailPane}>
              <TradeDetail trade={activeTrade} detail={detail} reviewIssue={review.reviewIssue} onBack={back}
                poolComparison={review.poolComparisonEnabled ? { state: review.comparison, onCompare: review.compareSelectedTrade } : undefined}
                onRetry={() => { focusTarget.current = 'detail'; void review.selectTrade(activeTrade, true); }}
                onRefresh={() => walletAddress && load(walletAddress, true)} />
            </div>}
          </div>
        ) : <div className="empty-layout"><StatusBanner state="empty" /><CoverageNotice coverage={lookup.data.coverage} /></div>)}
      </main>
    </>
  );
}

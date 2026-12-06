import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Icon } from './components/Icons';
import { Tabs } from './components/Tabs';
import { ComparePoolsPanel, type InitialPairPrefill } from './features/compare-pools/components/ComparePoolsPanel';
import { ReviewPanel } from './features/wallet-review/components/ReviewPanel';
import type { ReviewRow } from './features/wallet-review/hooks/reviewRun';
import { StatusBanner } from './features/wallet-review/components/StatusBanner';
import { TradeDetail } from './features/wallet-review/components/TradeDetail';
import { CoverageNotice, TradeList } from './features/wallet-review/components/TradeList';
import { TokenLabelsProvider } from './features/wallet-review/components/TokenName';
import { WalletLookupForm } from './features/wallet-review/components/WalletLookupForm';
import { useWalletReview } from './features/wallet-review/hooks/useWalletReview';
import type { PoolTrade } from './features/wallet-review/types';
import { shortenAddress } from './features/wallet-review/utils/address';
import { parseHomeUrl, pushHomeUrl, replaceHomeUrl, subscribePopState, type HomeTab } from './lib/urlState';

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

  const [initialUrl] = useState(() => (typeof window !== 'undefined' ? parseHomeUrl(window.location.search) : { tab: 'wallet' as const }));
  const [activeTab, setActiveTab] = useState<HomeTab>(initialUrl.tab);
  const pairSeq = useRef(0);
  const [initialPair, setInitialPair] = useState<InitialPairPrefill | undefined>(() =>
    initialUrl.tab === 'compare' && (initialUrl.sellMint || initialUrl.buyMint || initialUrl.window || initialUrl.hint)
      ? {
          sellMint: initialUrl.sellMint,
          buyMint: initialUrl.buyMint,
          windowMinutes: initialUrl.window,
          hint: initialUrl.hint,
          requestKey: 0,
        }
      : undefined,
  );
  const compareParamsRef = useRef<{ sellMint?: string; buyMint?: string; window?: 15 | 60 }>({
    sellMint: initialUrl.sellMint,
    buyMint: initialUrl.buyMint,
    window: initialUrl.window,
  });

  const activeRow = useRef<HTMLElement | null>(null);
  const savedListScroll = useRef<number | null>(null);
  const focusTarget = useRef<'detail' | 'row' | 'main' | null>(null);
  const main = useRef<HTMLElement>(null);
  const detailPane = useRef<HTMLDivElement>(null);
  const [lookupDraft, setLookupDraft] = useState('');
  const [isChanging, setChanging] = useState(false);
  const invalid = lookup.status === 'error' && lookup.error.code === 'INVALID_REQUEST';

  useEffect(() => {
    return subscribePopState((parsed) => {
      setActiveTab(parsed.tab);
      if (parsed.tab === 'compare') {
        compareParamsRef.current = { sellMint: parsed.sellMint, buyMint: parsed.buyMint, window: parsed.window };
        setInitialPair({
          sellMint: parsed.sellMint,
          buyMint: parsed.buyMint,
          windowMinutes: parsed.window,
          hint: parsed.hint,
          requestKey: ++pairSeq.current,
        });
        return;
      }
      if (!parsed.tradeId && !isDesktop && activeTrade) {
        focusTarget.current = 'row';
        review.clearSelection();
      } else if (parsed.tradeId && lookup.status === 'success') {
        const match = lookup.data.trades.find((item) => item.id === parsed.tradeId);
        if (match && match.id !== activeTrade?.id) {
          if (!isDesktop) focusTarget.current = 'detail';
          void review.selectTrade(match);
        }
      }
    });
  }, [activeTrade, isDesktop, lookup, review]);

  useLayoutEffect(() => {
    if (focusTarget.current === 'detail' && activeTrade) {
      window.scrollTo({ top: 0 });
      detailPane.current?.querySelector<HTMLElement>('#detail-heading')?.focus({ preventScroll: true });
      focusTarget.current = null;
    } else if (focusTarget.current === 'row' && !activeTrade) {
      if (savedListScroll.current !== null) {
        window.scrollTo({ top: savedListScroll.current });
        savedListScroll.current = null;
      } else {
        activeRow.current?.scrollIntoView({ block: 'center' });
      }
      activeRow.current?.focus({ preventScroll: true });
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
    if (!isDesktop) {
      savedListScroll.current = window.scrollY;
      focusTarget.current = 'detail';
      pushHomeUrl({ tab: 'wallet', tradeId: trade.id });
    } else {
      detailPane.current?.scrollTo({ top: 0 });
    }
    void review.selectTrade(trade);
  }

  function openSample(row: ReviewRow, opener: HTMLButtonElement) {
    activeRow.current = opener;
    if (!isDesktop) {
      savedListScroll.current = window.scrollY;
      focusTarget.current = 'detail';
      pushHomeUrl({ tab: 'wallet', tradeId: row.trade.id });
    } else {
      detailPane.current?.scrollTo({ top: 0 });
    }
    review.openReview(row);
  }

  function back() {
    focusTarget.current = 'row';
    review.clearSelection();
    if (!isDesktop) {
      replaceHomeUrl({ tab: 'wallet' });
    }
  }

  function handleTabChange(nextTab: HomeTab) {
    setActiveTab(nextTab);
    if (nextTab === 'compare') {
      pushHomeUrl({
        tab: 'compare',
        sellMint: compareParamsRef.current.sellMint,
        buyMint: compareParamsRef.current.buyMint,
        window: compareParamsRef.current.window,
      });
    } else {
      pushHomeUrl({ tab: 'wallet', tradeId: !isDesktop && activeTrade ? activeTrade.id : undefined });
    }
  }

  function handleCompareOverTime(sellMint: string, buyMint: string) {
    const windowMinutes = compareParamsRef.current.window ?? 15;
    compareParamsRef.current = { sellMint, buyMint, window: windowMinutes };
    setInitialPair({ sellMint, buyMint, windowMinutes, requestKey: ++pairSeq.current });
    setActiveTab('compare');
    pushHomeUrl({ tab: 'compare', sellMint, buyMint, window: windowMinutes });
  }

  const mobileDetail = !isDesktop && !!activeTrade;

  const walletPanel = (
    <TokenLabelsProvider value={review.labels}>
      {(lookup.status === 'idle' || invalid) && (
        <WalletLookupForm onLookup={load} initialAddress={lookupDraft} serverError={invalid} autoFocus={isChanging || invalid} />
      )}
      {lookup.status === 'loading' && <StatusBanner state="loading" context="lookup" />}
      {lookup.status === 'error' && !invalid && (
        <StatusBanner state="error" error={lookup.error} onRetry={() => walletAddress && load(walletAddress)} />
      )}
      {lookup.status === 'success' && (lookup.data.trades.length ? (
        <div className="review-grid">
          <div className="list-pane" hidden={mobileDetail}>
            <ReviewPanel
              snapshot={review.snapshot}
              onStart={review.reviewTrades}
              onRetryFailed={review.retryFailed}
              onOpen={openSample}
            />
            <TradeList
              key={lookup.data.walletAddress}
              data={lookup.data}
              inspected={review.inspected}
              activeId={activeTrade?.id}
              onSelect={select}
              onRefresh={() => load(lookup.data.walletAddress, true)}
            />
          </div>
          {activeTrade && (
            <div className="detail-pane" ref={detailPane}>
              <TradeDetail
                trade={activeTrade}
                detail={detail}
                reviewIssue={review.reviewIssue}
                isDesktop={isDesktop}
                poolComparison={review.poolComparisonEnabled ? { state: review.comparison, onCompare: review.compareSelectedTrade } : undefined}
                onCompareOverTime={handleCompareOverTime}
                onBack={back}
                onRetry={() => { focusTarget.current = 'detail'; void review.selectTrade(activeTrade, true); }}
                onRefresh={() => walletAddress && load(walletAddress, true)}
              />
            </div>
          )}
        </div>
      ) : (
        <div className="empty-layout"><StatusBanner state="empty" /><CoverageNotice coverage={lookup.data.coverage} /></div>
      ))}
    </TokenLabelsProvider>
  );

  const comparePanel = (
    <ComparePoolsPanel
      initialPair={initialPair}
      runtimePoolDirection={review.runtimePoolDirection}
      isDesktop={isDesktop}
      onPairStateChange={({ sellMint, buyMint, windowMinutes }) => {
        compareParamsRef.current = { sellMint, buyMint, window: windowMinutes };
        replaceHomeUrl({ tab: 'compare', sellMint, buyMint, window: windowMinutes });
      }}
    />
  );

  return (
    <>
      <a className="skip-link" href="#main-content">Skip to content</a>
      <header className="site-header">
        <div className="header-inner">
          <div className="brand"><span className="brand-icon"><Icon name="candlestick" size={21} /></span> <span>Solana Swap Review</span></div>
          {activeTab === 'wallet' && walletAddress && !invalid && (
            <div className="wallet-strip">
              <div className="wallet-context">
                <span className="wallet-chip mono" title={walletAddress}><Icon name="wallet" size={16} /> {shortenAddress(walletAddress)}</span>
                <span className="wallet-lookback">7-day lookback</span>
              </div>
              <button
                className="button button-secondary change-wallet"
                type="button"
                onClick={() => {
                  setChanging(true);
                  review.closeWallet();
                  replaceHomeUrl({ tab: 'wallet' });
                }}
              >
                Change wallet
              </button>
            </div>
          )}
        </div>
      </header>
      <main id="main-content" className="main-shell" tabIndex={-1} ref={main}>
        <TokenLabelsProvider value={review.labels}>
        <Tabs
          activeTab={activeTab}
          onChange={handleTabChange}
          tabs={[
            { id: 'wallet', label: 'Review Wallet', panel: walletPanel },
            { id: 'compare', label: 'Compare Pools', panel: comparePanel },
          ]}
        />
        </TokenLabelsProvider>
      </main>
    </>
  );
}

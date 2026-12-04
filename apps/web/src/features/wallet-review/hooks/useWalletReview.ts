import { useCallback, useEffect, useRef, useState } from 'react';
import { analyzePoolTrade, comparePools, getHealth, listWalletTrades, type PoolComparison } from '../../../lib/api/client';
import type { ApiError } from '../../../lib/api/errors';
import type { AnalysisResult, LoadState, PoolTrade, WalletTrades } from '../types';
import { AnalysisCoordinator, safeError, type Subscription } from './analysisCoordinator';
import { startReview, type ReviewOutcome, type ReviewRow, type ReviewRun, type ReviewSnapshot } from './reviewRun';

export { isReusableAnalysis } from './analysisCoordinator';

export type ComparisonState = LoadState<PoolComparison> | { status: 'queued' };

function canRetryComparison(error: ApiError): boolean {
  switch (error.code) {
    case 'TRADE_NOT_FOUND':
    case 'SERVICE_UNAVAILABLE':
    case 'INVALID_REQUEST':
    case 'TOO_LARGE':
    case 'NOT_FOUND':
    case 'METHOD_NOT_ALLOWED':
      return false;
    default:
      return true;
  }
}

export function useWalletReview(isDesktop: boolean) {
  const [walletAddress, setWalletAddress] = useState<string>();
  const [lookup, setLookup] = useState<LoadState<WalletTrades>>({ status: 'idle' });
  const [activeTrade, setActiveTrade] = useState<PoolTrade>();
  const [detail, setDetail] = useState<LoadState<AnalysisResult>>({ status: 'idle' });
  const [poolComparisonEnabled, setPoolComparisonEnabled] = useState(false);
  const [comparison, setComparison] = useState<ComparisonState>({ status: 'idle' });
  const healthRequest = useRef<Promise<boolean> | undefined>(undefined);
  const selection = useRef<string | undefined>(undefined);
  const comparisonRequest = useRef<Subscription | undefined>(undefined);
  const generation = useRef(0);
  const [reviewIssue, setReviewIssue] = useState<ReviewOutcome>();
  const [snapshot, setSnapshot] = useState<ReviewSnapshot>();
  const lookupRequest = useRef<AbortController | undefined>(undefined);
  const detailRequest = useRef<Subscription | undefined>(undefined);
  const coordinator = useRef<AnalysisCoordinator | undefined>(undefined);
  const run = useRef<ReviewRun | undefined>(undefined);
  const cache = useRef(new Map<string, Map<string, AnalysisResult>>());
  const [inspected, setInspected] = useState<ReadonlyMap<string, AnalysisResult>>(new Map());

  useEffect(() => {
    // Retain the one health promise across StrictMode's effect cleanup/setup replay.
    healthRequest.current ??= getHealth().then(health => health?.status === 'ok' && health.features?.poolComparison === true, () => false);
    let current = true;
    void healthRequest.current.then(enabled => { if (current) setPoolComparisonEnabled(enabled); });
    return () => { current = false; };
  }, []);

  const clearComparison = useCallback(() => {
    comparisonRequest.current?.detach();
    comparisonRequest.current = undefined;
  }, []);

  const changeSelection = useCallback((id?: string) => {
    if (id !== undefined && selection.current === id) return;
    selection.current = id;
    clearComparison();
    const cached = id === undefined ? undefined : coordinator.current?.getComparison(id);
    setComparison(cached ? { status: 'success', data: cached } : { status: 'idle' });
  }, [clearComparison]);

  const clearSelection = useCallback(() => {
    changeSelection();
    detailRequest.current?.detach();
    detailRequest.current = undefined;
    setActiveTrade(undefined);
    setDetail({ status: 'idle' });
    setReviewIssue(undefined);
  }, [changeSelection]);

  const invalidate = useCallback(() => {
    lookupRequest.current?.abort();
    lookupRequest.current = undefined;
    run.current?.cancel();
    run.current = undefined;
    clearComparison();
    coordinator.current?.close();
    coordinator.current = undefined;
    detailRequest.current = undefined;
  }, [clearComparison]);

  const loadWallet = useCallback(async (address: string, refresh = false) => {
    invalidate();
    clearSelection();
    setSnapshot(undefined);
    const request = new AbortController();
    lookupRequest.current = request;
    if (refresh) cache.current.delete(address);
    const results = cache.current.get(address) ?? new Map<string, AnalysisResult>();
    cache.current.set(address, results);
    setInspected(new Map(results));
    setWalletAddress(address);
    setLookup({ status: 'loading' });

    try {
      const data = await listWalletTrades({ walletAddress: address }, request.signal);
      if (request.signal.aborted) return;
      coordinator.current = new AnalysisCoordinator(
        (tradeId, signal) => analyzePoolTrade({ walletAddress: address, tradeId }, signal),
        results,
        (id, result) => setInspected(previous => new Map(previous).set(id, result)),
        { generation: ++generation.current, transport: (tradeId, signal) => comparePools({ walletAddress: address, tradeId }, signal) },
      );
      setLookup({ status: 'success', data });
    } catch (error) {
      if (!request.signal.aborted) setLookup({ status: 'error', error: safeError(error) });
    }
  }, [clearSelection, invalidate]);

  const selectTrade = useCallback((trade: PoolTrade, retry = false) => {
    const current = coordinator.current;
    if (!current) return;
    changeSelection(trade.id);
    setActiveTrade(trade);
    setReviewIssue(undefined);
    setDetail({ status: 'loading' });
    const previous = detailRequest.current;
    // Subscribe first so selecting the same pending row does not abort and resend it.
    detailRequest.current = current.subscribe(trade.id, 'detail', outcome => {
      setDetail(outcome.type === 'result' ? { status:'success', data:outcome.data } : { status:'error', error:outcome.error });
    }, { fresh: retry });
    previous?.detach();
  }, [changeSelection]);

  function openSample({ trade, outcome }: ReviewRow) {
    detailRequest.current?.detach();
    detailRequest.current = undefined;
    changeSelection(trade.id);
    setActiveTrade(trade);
    setReviewIssue(outcome);
    setDetail(outcome.type === 'result' ? {status:'success', data:outcome.data}
      : outcome.type === 'error' ? {status:'error', error:outcome.error} : {status:'idle'});
  }

  function compareSelectedTrade() {
    const current = coordinator.current;
    const id = activeTrade?.id;
    if (!current || !poolComparisonEnabled || id === undefined || selection.current !== id || comparisonRequest.current
      || detail.status !== 'success' || detail.data.trade.id !== id || detail.data.analysis.status !== 'available') return;
    if (comparison.status === 'success' && (comparison.data.comparison.status === 'available'
      || comparison.data.comparison.reason !== 'PEER_DATA_UNAVAILABLE')) return;
    if (comparison.status === 'error' && !canRetryComparison(comparison.error)) return;

    setComparison({ status: 'queued' });
    comparisonRequest.current = current.subscribeComparison(id, outcome => {
      comparisonRequest.current = undefined;
      setComparison(outcome.type === 'result' ? { status: 'success', data: outcome.data } : { status: 'error', error: outcome.error });
    }, {
      isCurrent: () => coordinator.current === current && selection.current === id,
      onStart: () => setComparison({ status: 'loading' }),
    });
  }

  function reviewTrades() {
    if (lookup.status !== 'success' || !coordinator.current || !lookup.data.trades.length) return;
    run.current = startReview(coordinator.current, lookup.data.trades, setSnapshot);
  }

  useEffect(() => {
    if (isDesktop && !activeTrade && lookup.status === 'success' && lookup.data.trades[0]) {
      selectTrade(lookup.data.trades[0]);
    }
  }, [isDesktop, lookup, activeTrade, selectTrade]);

  useEffect(() => invalidate, [invalidate]);

  function closeWallet() {
    invalidate();
    clearSelection();
    setSnapshot(undefined);
    setWalletAddress(undefined);
    setLookup({ status: 'idle' });
    setInspected(new Map());
  }

  return {
    walletAddress, lookup, activeTrade, detail, inspected, snapshot, reviewIssue,
    poolComparisonEnabled, comparison, compareSelectedTrade,
    loadWallet, selectTrade, clearSelection, closeWallet, reviewTrades, openSample,
  };
}

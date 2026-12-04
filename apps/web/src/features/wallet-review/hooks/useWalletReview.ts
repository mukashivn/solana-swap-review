import { useCallback, useEffect, useRef, useState } from 'react';
import { analyzePoolTrade, listWalletTrades } from '../../../lib/api/client';
import type { AnalysisResult, LoadState, PoolTrade, WalletTrades } from '../types';
import { AnalysisCoordinator, safeError, type Subscription } from './analysisCoordinator';
import { startReview, type ReviewOutcome, type ReviewRow, type ReviewRun, type ReviewSnapshot } from './reviewRun';

export { isReusableAnalysis } from './analysisCoordinator';

export function useWalletReview(isDesktop: boolean) {
  const [walletAddress, setWalletAddress] = useState<string>();
  const [lookup, setLookup] = useState<LoadState<WalletTrades>>({ status: 'idle' });
  const [activeTrade, setActiveTrade] = useState<PoolTrade>();
  const [detail, setDetail] = useState<LoadState<AnalysisResult>>({ status: 'idle' });
  const [reviewIssue, setReviewIssue] = useState<ReviewOutcome>();
  const [snapshot, setSnapshot] = useState<ReviewSnapshot>();
  const lookupRequest = useRef<AbortController | undefined>(undefined);
  const detailRequest = useRef<Subscription | undefined>(undefined);
  const coordinator = useRef<AnalysisCoordinator | undefined>(undefined);
  const run = useRef<ReviewRun | undefined>(undefined);
  const cache = useRef(new Map<string, Map<string, AnalysisResult>>());
  const [inspected, setInspected] = useState<ReadonlyMap<string, AnalysisResult>>(new Map());

  const clearSelection = useCallback(() => {
    detailRequest.current?.detach();
    detailRequest.current = undefined;
    setActiveTrade(undefined);
    setDetail({ status: 'idle' });
    setReviewIssue(undefined);
  }, []);

  const invalidate = useCallback(() => {
    lookupRequest.current?.abort();
    lookupRequest.current = undefined;
    run.current?.cancel();
    run.current = undefined;
    coordinator.current?.close();
    coordinator.current = undefined;
    detailRequest.current = undefined;
  }, []);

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
      );
      setLookup({ status: 'success', data });
    } catch (error) {
      if (!request.signal.aborted) setLookup({ status: 'error', error: safeError(error) });
    }
  }, [clearSelection, invalidate]);

  const selectTrade = useCallback((trade: PoolTrade, retry = false) => {
    const current = coordinator.current;
    if (!current) return;
    setActiveTrade(trade);
    setReviewIssue(undefined);
    setDetail({ status: 'loading' });
    const previous = detailRequest.current;
    // Subscribe first so selecting the same pending row does not abort and resend it.
    detailRequest.current = current.subscribe(trade.id, 'detail', outcome => {
      setDetail(outcome.type === 'result' ? { status:'success', data:outcome.data } : { status:'error', error:outcome.error });
    }, { fresh: retry });
    previous?.detach();
  }, []);

  function openSample({ trade, outcome }: ReviewRow) {
    detailRequest.current?.detach();
    detailRequest.current = undefined;
    setActiveTrade(trade);
    setReviewIssue(outcome);
    setDetail(outcome.type === 'result' ? {status:'success', data:outcome.data}
      : outcome.type === 'error' ? {status:'error', error:outcome.error} : {status:'idle'});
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
    loadWallet, selectTrade, clearSelection, closeWallet, reviewTrades, openSample,
  };
}

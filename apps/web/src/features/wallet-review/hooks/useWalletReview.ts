import { useCallback, useEffect, useRef, useState } from 'react';
import { analyzePoolTrade, listWalletTrades } from '../../../lib/api/client';
import { ApiError } from '../../../lib/api/errors';
import type { AnalysisResult, LoadState, PoolTrade, WalletTrades } from '../types';

function safeError(error: unknown): ApiError {
  return error instanceof ApiError ? error : new ApiError('NETWORK_ERROR', 'The request failed.');
}

export function isReusableAnalysis({ analysis }: AnalysisResult): boolean {
  return analysis.status === 'available' || analysis.reason !== 'MARKET_DATA_UNAVAILABLE';
}

export function useWalletReview(isDesktop: boolean) {
  const [walletAddress, setWalletAddress] = useState<string>();
  const [lookup, setLookup] = useState<LoadState<WalletTrades>>({ status: 'idle' });
  const [activeTrade, setActiveTrade] = useState<PoolTrade>();
  const [detail, setDetail] = useState<LoadState<AnalysisResult>>({ status: 'idle' });
  const lookupRequest = useRef<AbortController | undefined>(undefined);
  const detailRequest = useRef<AbortController | undefined>(undefined);
  const cache = useRef(new Map<string, Map<string, AnalysisResult>>());
  const [inspected, setInspected] = useState<ReadonlyMap<string, AnalysisResult>>(new Map());

  const clearSelection = useCallback(() => {
    detailRequest.current?.abort();
    detailRequest.current = undefined;
    setActiveTrade(undefined);
    setDetail({ status: 'idle' });
  }, []);

  const loadWallet = useCallback(async (address: string, refresh = false) => {
    lookupRequest.current?.abort();
    clearSelection();
    const request = new AbortController();
    lookupRequest.current = request;
    if (refresh) cache.current.delete(address);
    setInspected(cache.current.get(address) ?? new Map());
    setWalletAddress(address);
    setLookup({ status: 'loading' });

    try {
      const data = await listWalletTrades({ walletAddress: address }, request.signal);
      if (!request.signal.aborted) setLookup({ status: 'success', data });
    } catch (error) {
      if (!request.signal.aborted) setLookup({ status: 'error', error: safeError(error) });
    }
  }, [clearSelection]);

  const selectTrade = useCallback(async (trade: PoolTrade, retry = false) => {
    if (!walletAddress) return;
    detailRequest.current?.abort();
    detailRequest.current = undefined;
    setActiveTrade(trade);
    const existing = cache.current.get(walletAddress)?.get(trade.id);
    if (existing && !retry && isReusableAnalysis(existing)) {
      setDetail({ status: 'success', data: existing });
      return;
    }

    const request = new AbortController();
    detailRequest.current = request;
    setDetail({ status: 'loading' });
    try {
      const data = await analyzePoolTrade({ walletAddress, tradeId: trade.id }, request.signal);
      if (request.signal.aborted) return;
      const updated = new Map(cache.current.get(walletAddress));
      updated.set(trade.id, data);
      cache.current.set(walletAddress, updated);
      setInspected(updated);
      setDetail({ status: 'success', data });
    } catch (error) {
      if (!request.signal.aborted) setDetail({ status: 'error', error: safeError(error) });
    }
  }, [walletAddress]);

  useEffect(() => {
    if (isDesktop && !activeTrade && lookup.status === 'success' && lookup.data.trades[0]) {
      void selectTrade(lookup.data.trades[0]);
    }
  }, [isDesktop, lookup, activeTrade, selectTrade]);

  useEffect(() => () => {
    lookupRequest.current?.abort();
    detailRequest.current?.abort();
  }, []);

  function closeWallet() {
    lookupRequest.current?.abort();
    lookupRequest.current = undefined;
    clearSelection();
    setWalletAddress(undefined);
    setLookup({ status: 'idle' });
    setInspected(new Map());
  }

  return {
    walletAddress, lookup, activeTrade, detail, inspected,
    loadWallet, selectTrade, clearSelection, closeWallet,
  };
}

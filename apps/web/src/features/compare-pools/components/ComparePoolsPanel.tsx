import { useEffect, useState } from 'react';
import type { PairComparisonRequest } from '../../../lib/api/client';
import { useCompareOperation } from '../hooks/useCompareOperation';
import { toTokenOption, type TokenOption } from '../tokens';
import { ComparePoolsForm } from './ComparePoolsForm';
import { CompareStates } from './CompareStates';

export type InitialPairPrefill = {
  sellMint?: string;
  buyMint?: string;
  windowMinutes?: 15 | 60;
  hint?: string;
  requestKey?: number;
};

type Props = {
  initialPair?: InitialPairPrefill;
  isDesktop: boolean;
  runtimePoolDirection?: boolean;
  onPairStateChange?: (next: { sellMint?: string; buyMint?: string; windowMinutes: 15 | 60 }) => void;
};

export function ComparePoolsPanel({ initialPair, isDesktop, runtimePoolDirection, onPairStateChange }: Props) {
  const [sell, setSell] = useState<TokenOption | null>(() =>
    initialPair?.sellMint ? toTokenOption(initialPair.sellMint) : null,
  );
  const [buy, setBuy] = useState<TokenOption | null>(() =>
    initialPair?.buyMint ? toTokenOption(initialPair.buyMint) : null,
  );
  const [windowMinutes, setWindowMinutes] = useState<15 | 60>(initialPair?.windowMinutes ?? 15);
  const [hint, setHint] = useState<string | undefined>(initialPair?.hint);
  const [mobileEditing, setMobileEditing] = useState(true);
  const { state, promptResubmit, submit, retry, invalidateOnInputChange } = useCompareOperation();

  useEffect(() => {
    if (!initialPair) return;
    setSell(initialPair.sellMint ? toTokenOption(initialPair.sellMint) : null);
    setBuy(initialPair.buyMint ? toTokenOption(initialPair.buyMint) : null);
    if (initialPair.windowMinutes) setWindowMinutes(initialPair.windowMinutes);
    setHint(initialPair.hint);
    invalidateOnInputChange();
    setMobileEditing(true);
  }, [initialPair, invalidateOnInputChange]);

  function notifyChange(nextSell: TokenOption | null, nextBuy: TokenOption | null, nextWindow: 15 | 60) {
    setHint(undefined);
    invalidateOnInputChange();
    onPairStateChange?.({
      sellMint: nextSell?.mint,
      buyMint: nextBuy?.mint,
      windowMinutes: nextWindow,
    });
  }

  function handleSellChange(next: TokenOption | null) {
    setSell(next);
    notifyChange(next, buy, windowMinutes);
  }

  function handleBuyChange(next: TokenOption | null) {
    setBuy(next);
    notifyChange(sell, next, windowMinutes);
  }

  function handleSwapDirection() {
    const nextSell = buy;
    const nextBuy = sell;
    setSell(nextSell);
    setBuy(nextBuy);
    notifyChange(nextSell, nextBuy, windowMinutes);
  }

  function handleWindowChange(next: 15 | 60) {
    setWindowMinutes(next);
    notifyChange(sell, buy, next);
  }

  function handleSubmit() {
    if (!sell || !buy || sell.mint === buy.mint) return;
    setHint(undefined);
    if (!isDesktop) setMobileEditing(false);
    const body: PairComparisonRequest = {
      sellMint: sell.mint,
      buyMint: buy.mint,
      windowMinutes,
    };
    submit(body);
  }

  const hasResultOrError = state.status === 'success' || state.status === 'error';
  const canCollapse = !isDesktop && hasResultOrError;
  const collapsed = canCollapse && !mobileEditing;

  return (
    <div className="compare-grid">
      <ComparePoolsForm
        sell={sell}
        buy={buy}
        windowMinutes={windowMinutes}
        loading={state.status === 'loading'}
        runtimePoolDirection={runtimePoolDirection}
        canCollapse={canCollapse}
        collapsed={collapsed}
        onToggleCollapse={() => setMobileEditing((prev) => !prev)}
        onSellChange={handleSellChange}
        onBuyChange={handleBuyChange}
        onSwapDirection={handleSwapDirection}
        onWindowChange={handleWindowChange}
        onSubmit={handleSubmit}
      />
      <CompareStates
        state={state}
        promptResubmit={promptResubmit}
        hasPair={Boolean(sell && buy && sell.mint !== buy.mint)}
        hint={hint}
        onRetry={retry}
      />
    </div>
  );
}

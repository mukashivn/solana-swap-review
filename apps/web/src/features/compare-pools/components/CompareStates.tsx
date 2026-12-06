import { useEffect, useState } from 'react';
import { Icon } from '../../../components/Icons';
import { StatusBanner } from '../../wallet-review/components/StatusBanner';
import type { CompareOperationState } from '../hooks/useCompareOperation';
import { hasRuntimeExclusions } from '../utils/compareCopy';
import { CompareResults } from './CompareResults';

type Props = {
  state: CompareOperationState;
  promptResubmit: boolean;
  hasPair: boolean;
  hint?: string;
  onRetry: () => void;
};

function throttledWaitSeconds(state: CompareOperationState): number {
  if (state.status !== 'error') return 0;
  const { error } = state;
  if (
    (error.code === 'RATE_LIMITED' || error.code === 'UPSTREAM_THROTTLED') &&
    typeof error.retryAfterSeconds === 'number' &&
    error.retryAfterSeconds > 0
  ) {
    return error.retryAfterSeconds;
  }
  return 0;
}

export function CompareStates({ state, promptResubmit, hasPair, hint, onRetry }: Props) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [fallbackUntil, setFallbackUntil] = useState<number | undefined>(() => {
    const secs = throttledWaitSeconds(state);
    return state.status === 'error' && !state.retryAfterUntil && secs > 0 ? Date.now() + secs * 1000 : undefined;
  });

  const errorObj = state.status === 'error' ? state.error : undefined;
  const explicitUntil = state.status === 'error' ? state.retryAfterUntil : undefined;

  useEffect(() => {
    const secs = throttledWaitSeconds(state);
    setFallbackUntil(state.status === 'error' && !explicitUntil && secs > 0 ? Date.now() + secs * 1000 : undefined);
  }, [state, errorObj, explicitUntil]);

  const retryAfterUntil = explicitUntil ?? fallbackUntil;

  useEffect(() => {
    setNowMs(Date.now());
    if (!retryAfterUntil || Date.now() >= retryAfterUntil) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [retryAfterUntil]);

  const remainingWaitSec = retryAfterUntil && nowMs < retryAfterUntil
    ? Math.ceil((retryAfterUntil - nowMs) / 1000)
    : 0;

  return (
    <div className="compare-states-pane">
      <p className="sr-only" role="status">
        {state.status === 'success' && hasRuntimeExclusions(state.result)
          ? 'Some matching pools were not compared. See results for reasons.'
          : ''}
      </p>
      {hint && (
        <div className="status-banner status-problem" role="status">
          <Icon name="info" size={18} />
          <p>{hint}</p>
        </div>
      )}
      {state.status === 'idle' && (
        <article className="status-banner compare-idle-card">
          <Icon name="candlestick" size={20} />
          <div>
            <h2>{promptResubmit ? 'Inputs updated' : hasPair ? 'Ready to compare' : 'Choose a token pair'}</h2>
            <p>
              {promptResubmit
                ? 'Press Compare pools to load results for your updated selection.'
                : hasPair
                  ? 'Press Compare pools to check up to three pools for this pair.'
                  : 'Incomplete pair — select distinct Sell and Buy tokens, then press Compare pools.'}
            </p>
          </div>
        </article>
      )}
      {state.status === 'loading' && (
        <div className="status-banner loading-state" role="status" aria-live="polite" aria-atomic="true">
          <p><Icon name="hourglass" /> Comparing up to 3 pools across recent closed UTC minutes…</p>
          <div className="skeleton-stack" aria-hidden="true"><span /><span /><span /></div>
        </div>
      )}
      {state.status === 'error' && (
        <StatusBanner
          state="error"
          error={state.error}
          context="pool-search"
          onRetry={onRetry}
          retryDisabled={remainingWaitSec > 0}
          retryWaitSeconds={remainingWaitSec > 0 ? remainingWaitSec : undefined}
        />
      )}
      {state.status === 'success' && (
        <CompareResults result={state.result} />
      )}
    </div>
  );
}

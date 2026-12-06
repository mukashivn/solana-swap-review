import type { RequestScope } from '../app';
import type { DirectionCache, DirectionOutcome } from '../cache/directionCache';
import { mapLimit } from '../domain/concurrency';
import type { OrientationConfig } from '../domain/orientationMode';
import {
  compareCandidates, normalizeToBuyPerSell, orientationMode, pairObservations, SELECTION_LIMIT,
  type ComparisonWindow, type DiscoveredPairPool, type OrientationRegistry,
  type PairCandidate, type PairNotComparedPool, type PoolMinuteState,
} from '../domain/pairComparison';
import { prepareRuntimeHistory, verifyRuntimeDirection } from '../domain/runtimeDirection';
import type { PairReadBudget } from '../providers/tradeBudget';
import { UpstreamThrottledError, type PoolComparisonProvider } from '../providers/types';
import { upstreamApiError } from './walletTrades';

const BASE_CONFIG = { mode: 'base_literal' } as const;
type Reason = PairNotComparedPool['reason'];
type Target = DiscoveredPairPool & { recorded: OrientationConfig | null; cachedPositive: boolean };
type State = { kind: 'pool'; value: PoolMinuteState } | { kind: 'disclosed'; value: PairNotComparedPool };

function disclose(pool: Pick<Target, 'poolAddress' | 'dex'>, reason: Reason): PairNotComparedPool {
  return { poolAddress: pool.poolAddress, dex: pool.dex, reason };
}

function withoutData(pool: Target, status: 'failed' | 'skipped' | 'no_data', failureReason: Extract<PoolMinuteState, { status: 'failed' | 'skipped' | 'no_data' }>['failureReason']): State {
  const { poolAddress, dex, selectionOrder, recorded, cachedPositive } = pool;
  const directionSource = failureReason === 'ORIENTATION_UNVERIFIED' ? undefined
    : recorded ? 'recorded' : cachedPositive ? 'recent_swaps' : undefined;
  return { kind: 'pool', value: { poolAddress, dex, selectionOrder, status, failureReason, minutesWithData: 0, directionSource } };
}

export function prepareRuntimeComparison(
  candidates: readonly PairCandidate[], sellMint: string, buyMint: string,
  window: ComparisonWindow, registry: OrientationRegistry, cache: DirectionCache,
  clock: () => number,
) {
  const recorded: Target[] = [];
  const unknowns: Target[] = [];
  const exclusions: PairNotComparedPool[] = [];
  const now = clock();
  for (const candidate of [...candidates].sort(compareCandidates)) {
    if (candidate.conflicted) {
      exclusions.push(disclose(candidate, 'ORIENTATION_UNVERIFIED'));
      continue;
    }
    const orientation = orientationMode(candidate, sellMint, registry);
    if (orientation.mode !== 'unverified') {
      recorded.push({ ...candidate, selectionOrder: 1, recorded: orientation, cachedPositive: false });
      continue;
    }
    const verdict = cache.get(candidate, window.requestedMinutes, now);
    if (verdict?.kind === 'negative') exclusions.push(disclose(candidate, verdict.reason));
    else unknowns.push({ ...candidate, selectionOrder: 1, recorded: null, cachedPositive: verdict?.kind === 'verified' });
  }
  const ordered = [...recorded, ...unknowns];
  const selected = ordered.slice(0, SELECTION_LIMIT).map((pool, i) => ({ ...pool, selectionOrder: (i + 1) as Target['selectionOrder'] }));
  for (const pool of ordered.slice(SELECTION_LIMIT)) {
    exclusions.push(disclose(pool, pool.recorded ? 'SELECTION_CAP' : 'RUNTIME_SELECTION_CAP'));
  }
  type Ready = { index: number; pool: Target; prepared: Extract<ReturnType<typeof prepareRuntimeHistory>, { status: 'ready' }> };
  const states: (State | undefined)[] = selected.map(() => undefined);
  const hasHistory = new Set<number>();

  function finish() {
    const poolStates: PoolMinuteState[] = [];
    const notCompared = [...exclusions];
    for (const [i, pool] of selected.entries()) {
      const state = states[i] ?? (hasHistory.has(i) && !pool.recorded && !pool.cachedPositive
        ? { kind: 'disclosed' as const, value: disclose(pool, 'CHECK_SKIPPED') }
        : withoutData(pool, 'skipped', 'DEADLINE'));
      if (state.kind === 'pool') poolStates.push(state.value);
      else notCompared.push(state.value);
    }
    return { poolStates, notCompared };
  }

  function compared(pool: Target, observations: Extract<PoolMinuteState, { status: 'compared' }>['observations']): State {
    return { kind: 'pool', value: {
      poolAddress: pool.poolAddress, dex: pool.dex, selectionOrder: pool.selectionOrder,
      directionSource: pool.recorded ? 'recorded' : 'recent_swaps', status: 'compared', failureReason: null,
      minutesWithData: observations.size, observations,
    } };
  }

  function runtimeState(pool: Target, prepared: Ready['prepared']): State {
    const observations = new Map<number, NonNullable<ReturnType<typeof normalizeToBuyPerSell>>>();
    for (const [minute, candle] of prepared.candles) {
      const close = normalizeToBuyPerSell(candle.close, pool, sellMint, buyMint, BASE_CONFIG);
      if (close) observations.set(minute + 60, close);
    }
    return observations.size ? compared(pool, observations) : withoutData({ ...pool, cachedPositive: true }, 'no_data', null);
  }

  async function run(provider: PoolComparisonProvider, scope: RequestScope, budget: PairReadBudget) {
    const pageSize = window.requestedMinutes === 15 ? 17 : 62;
    const { signal } = scope;
    const histories = await mapLimit(selected, 2, async (pool, index): Promise<Ready | null> => {
      if (signal.aborted || (scope.remainingMs?.() ?? 10_000) < 3_000 || !budget.tryStart('history')) {
        states[index] = withoutData(pool, 'skipped', 'DEADLINE');
        return null;
      }
      try {
        scope.upstreamCalls++;
        const raw = await provider.poolOhlcv(pool.poolAddress, window.endSec, signal, pool.recorded?.mode === 'mint' ? sellMint : 'base', pageSize);
        signal.throwIfAborted();
        if (pool.recorded) {
          const observation = pairObservations(raw, pool, sellMint, buyMint, window, pool.recorded);
          states[index] = observation.status === 'compared' ? compared(pool, observation.observations) : withoutData(pool, observation.status, observation.failureReason);
          return null;
        }
        const prepared = prepareRuntimeHistory(raw, pool, window);
        if (prepared.status === 'failed') {
          states[index] = prepared.failureReason === 'ORIENTATION_UNVERIFIED'
            ? { kind: 'disclosed', value: disclose(pool, 'CHECK_UNAVAILABLE') }
            : withoutData(pool, 'failed', prepared.failureReason);
        } else if (prepared.status === 'no_data') states[index] = withoutData(pool, 'no_data', null);
        else if (prepared.status === 'near_parity') states[index] = { kind: 'disclosed', value: disclose(pool, 'NEAR_PARITY') };
        else if (pool.cachedPositive) states[index] = runtimeState(pool, prepared);
        else { hasHistory.add(index); return { pool, index, prepared }; }
      } catch (error) {
        budget.observeError(error);
        signal.throwIfAborted();
        if (pool.recorded) {
          const upstream = upstreamApiError(error);
          if (!upstream) throw error;
          if (upstream.code === 'SERVICE_UNAVAILABLE') throw upstream;
        }
        states[index] = withoutData(pool, 'failed', 'UPSTREAM_ERROR');
      }
      return null;
    }, signal);

    const ready = histories.filter((history): history is Ready => history !== null);
    const remaining = budget.verificationDeadlineMs - clock();
    if (!ready.length || remaining <= 0) return;
    const verification = new AbortController();
    const abortVerification = () => verification.abort();
    signal.addEventListener('abort', abortVerification, { once: true });
    const tick = setTimeout(abortVerification, remaining);
    try {
      await mapLimit(ready, 2, async ({ index, pool, prepared }) => {
        if (!provider.poolTrades) {
          states[index] = { kind: 'disclosed', value: disclose(pool, 'CHECK_UNAVAILABLE') };
          return;
        }
        if (!budget.tryStart('trades')) return;
        try {
          scope.upstreamCalls++;
          const swaps = await provider.poolTrades(pool.poolAddress, verification.signal);
          if (verification.signal.aborted || clock() >= budget.verificationDeadlineMs) return;
          const verdict = verifyRuntimeDirection(prepared, pool, swaps);
          const outcome: DirectionOutcome = verdict === 'VERIFIED' ? 'verified' : verdict;
          const state: State = verdict === 'VERIFIED' ? runtimeState(pool, prepared) : { kind: 'disclosed', value: disclose(pool, verdict) };
          const checkedAt = clock();
          if (signal.aborted || verification.signal.aborted || checkedAt >= budget.verificationDeadlineMs) return;
          cache.set(pool, window.requestedMinutes, outcome, checkedAt);
          states[index] = state;
        } catch (error) {
          budget.observeError(error);
          if (!verification.signal.aborted && clock() < budget.verificationDeadlineMs) {
            states[index] = { kind: 'disclosed', value: disclose(pool, error instanceof UpstreamThrottledError ? 'CHECK_SKIPPED' : 'CHECK_UNAVAILABLE') };
          }
        }
      }, verification.signal);
    } catch (error) {
      if (!verification.signal.aborted) throw error;
    } finally {
      clearTimeout(tick);
      signal.removeEventListener('abort', abortVerification);
    }
  }
  return { run, finish };
}

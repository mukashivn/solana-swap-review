import { DirectionCache } from '../cache/directionCache';
import { TradeBudget } from '../providers/tradeBudget';
import { prepareRuntimeComparison } from './runtimePairComparison';
import { ApiError, type Handler } from '../app';
import { mapLimit } from '../domain/concurrency';
import type { OrientationConfig } from '../domain/orientationMode';
import {
  buildPairResult,
  mergePairCandidates,
  comparisonWindow,
  orientationMode,
  PAIR_ORIENTATION_MODES,
  pairComparisonRequestSchema,
  pairObservations,
  parsePairCandidates,
  selectPairPools,
  type DiscoveredPairPool,
  type PairCandidate,
  type PairDiscoveryScope,
  type PairNotComparedPool,
  type OrientationRegistry,
  type PoolMinuteState,
} from '../domain/pairComparison';
import {
  UpstreamAuthError, UpstreamSchemaError, UpstreamThrottledError, UpstreamTimeoutError,
  type PoolComparisonProvider,
} from '../providers/types';
import { tokenLabelsFromIncluded } from '../domain/tokenLabels';
import type { TokenLabelCache } from '../cache/tokenMetadataCache';
import { upstreamApiError } from './walletTrades';

const OPTIONAL_CALL_BUDGET_MS = 3_000;

type SideOutcome =
  | { side: 'sell' | 'buy'; ok: true; rowsScanned: number; candidates: PairCandidate[] }
  | { side: 'sell' | 'buy'; ok: false; error: unknown };

/** Typed failures ordered auth, throttle, timeout, schema, unavailable. Unknown errors are not ranked. */
function failurePrecedence(error: unknown): number {
  if (error instanceof UpstreamAuthError) return 0;
  if (error instanceof UpstreamThrottledError) return 1;
  if (error instanceof UpstreamTimeoutError) return 2;
  if (error instanceof UpstreamSchemaError) return 3;
  return upstreamApiError(error) ? 4 : -1;
}

function failedState(
  pool: DiscoveredPairPool,
  status: 'failed' | 'skipped',
  failureReason: 'UPSTREAM_ERROR' | 'ORIENTATION_UNVERIFIED' | 'DEADLINE',
): PoolMinuteState {
  return {
    poolAddress: pool.poolAddress,
    dex: pool.dex,
    selectionOrder: pool.selectionOrder,
    status,
    failureReason,
    minutesWithData: 0,
  };
}

export function createPairPoolComparisonHandler(
  provider: PoolComparisonProvider,
  options?: { clock?: () => number; registry?: OrientationRegistry; labels?: TokenLabelCache; runtimeDirection?: boolean; directionCache?: DirectionCache; tradeBudget?: TradeBudget },
): Handler {
  const clock = options?.clock ?? Date.now;
  const registry = options?.registry ?? PAIR_ORIENTATION_MODES;

  const runtime = options?.runtimeDirection === true;
  const budgetState = runtime ? options?.tradeBudget ?? new TradeBudget(clock) : undefined;
  const directionCache = runtime ? options?.directionCache ?? new DirectionCache() : undefined;

  return async (body, scope) => {
    const parsed = pairComparisonRequestSchema.safeParse(body);
    if (!parsed.success) throw new ApiError('INVALID_REQUEST');

    const { sellMint, buyMint, windowMinutes } = parsed.data;
    const { signal } = scope;
    const budget = budgetState?.startRequest(scope.startedAtMs ?? clock());
    const window = comparisonWindow(Math.floor(clock() / 1_000), windowMinutes);
    const limit: 17 | 62 = windowMinutes === 15 ? 17 : 62;

    let selectedPools: DiscoveredPairPool[];
    let notCompared: PairNotComparedPool[];
    let discovery: PairDiscoveryScope;
    let runtimeComparison: ReturnType<typeof prepareRuntimeComparison> | undefined;
    try {
      signal.throwIfAborted();
      // One wave: a search per token side, no retry and no backfill page.
      const searches: Array<['sell' | 'buy', string]> = [['sell', sellMint], ['buy', buyMint]];
      const outcomes: SideOutcome[] = await Promise.all(searches.map(async ([side, mint]): Promise<SideOutcome> => {
        try {
          if (budget && !budget.tryStart('discovery')) throw new UpstreamTimeoutError();
          scope.upstreamCalls++;
          const raw = await provider.tokenPools(mint, signal);
          signal.throwIfAborted();
          const parsedSide = parsePairCandidates(raw, sellMint, buyMint);
          if (!parsedSide) throw new UpstreamSchemaError();
          if (options?.labels) {
            const seededAt = clock();
            for (const label of tokenLabelsFromIncluded(raw)) options.labels.setLabel(label, seededAt);
          }
          return { side, ok: true, rowsScanned: parsedSide.rowsScanned, candidates: parsedSide.candidates };
        } catch (error) {
          budget?.observeError(error);
          if (signal.aborted) throw error;
          return { side, ok: false, error };
        }
      }));
      signal.throwIfAborted();
      const failed = outcomes.filter((o): o is Extract<SideOutcome, { ok: false }> => !o.ok);
      const unknown = failed.find((o) => failurePrecedence(o.error) < 0);
      if (unknown) throw unknown.error;
      if (failed.length === outcomes.length) {
        throw [...failed].sort((a, b) => failurePrecedence(a.error) - failurePrecedence(b.error))[0]!.error;
      }
      const candidates = mergePairCandidates(...outcomes.map((o) => (o.ok ? o.candidates : [])));
      if (directionCache) {
        runtimeComparison = prepareRuntimeComparison(candidates, sellMint, buyMint, window, registry, directionCache, clock);
        selectedPools = [];
        notCompared = [];
      } else {
        const picked = selectPairPools(candidates, sellMint, registry);
        selectedPools = picked.selected;
        notCompared = picked.notCompared;
      }
      discovery = {
        sides: outcomes.map((o) => ({
          side: o.side,
          status: o.ok ? ('success' as const) : ('unavailable' as const),
          rowsSearched: o.ok ? o.rowsScanned : 0,
        })),
        uniqueMatches: candidates.length,
      };
    } catch (error) {
      signal.throwIfAborted();
      throw upstreamApiError(error) ?? error;
    }

    if (runtimeComparison && budget) {
      const comparison = runtimeComparison;
      const finalize = () => {
        const result = buildPairResult({ sellMint, buyMint, window, discovery, ...comparison.finish() });
        scope.analysisOutcome = result.status === 'available' || result.status === 'partial' ? 'available' : 'unavailable';
        return { ...result, upstreamCalls: scope.upstreamCalls };
      };
      scope.deadlineFallback = finalize;
      await comparison.run(provider, scope, budget);
      return finalize();
    }

    if (selectedPools.length === 0) {
      const emptyResult = buildPairResult({ sellMint, buyMint, window, poolStates: [], notCompared, discovery });
      scope.analysisOutcome = 'unavailable';
      return emptyResult;
    }

    const poolStates: Array<PoolMinuteState | undefined> = new Array(selectedPools.length);
    const verifiedTargets: Array<{ index: number; pool: DiscoveredPairPool; config: OrientationConfig }> = [];

    selectedPools.forEach((pool, index) => {
      const config = orientationMode(pool, sellMint, registry);
      if (config.mode === 'unverified') {
        poolStates[index] = failedState(pool, 'failed', 'ORIENTATION_UNVERIFIED');
      } else {
        verifiedTargets.push({ index, pool, config });
      }
    });

    const finalize = (forDeadlineAbort = false) => {
      const resolved = selectedPools.map(
        (pool, index) => poolStates[index] ?? failedState(pool, forDeadlineAbort ? 'skipped' : 'failed', forDeadlineAbort ? 'DEADLINE' : 'UPSTREAM_ERROR'),
      );
      const result = buildPairResult({ sellMint, buyMint, window, poolStates: resolved, notCompared, discovery });
      scope.analysisOutcome = result.status === 'available' || result.status === 'partial' ? 'available' : 'unavailable';
      return result;
    };

    scope.deadlineFallback = () => finalize(true);

    await mapLimit(
      verifiedTargets,
      2,
      async ({ index, pool, config }) => {
        signal.throwIfAborted();
        if ((scope.remainingMs?.() ?? 0) < OPTIONAL_CALL_BUDGET_MS) {
          poolStates[index] = failedState(pool, 'skipped', 'DEADLINE');
          return;
        }
        try {
          scope.upstreamCalls += 1;
          const tokenParam = config.mode === 'mint' ? sellMint : 'base';
          const rawOhlcv = await provider.poolOhlcv(pool.poolAddress, window.endSec, signal, tokenParam, limit);
          signal.throwIfAborted();
          const observed = pairObservations(rawOhlcv, pool, sellMint, buyMint, window, config);
          if (observed.status === 'compared') {
            poolStates[index] = {
              poolAddress: pool.poolAddress,
              dex: pool.dex,
              selectionOrder: pool.selectionOrder,
              status: 'compared',
              failureReason: null,
              minutesWithData: observed.observations.size,
              observations: observed.observations,
            };
          } else if (observed.status === 'no_data') {
            poolStates[index] = {
              poolAddress: pool.poolAddress,
              dex: pool.dex,
              selectionOrder: pool.selectionOrder,
              status: 'no_data',
              failureReason: null,
              minutesWithData: 0,
            };
          } else {
            poolStates[index] = failedState(pool, 'failed', observed.failureReason);
          }
        } catch (error) {
          signal.throwIfAborted();
          const upstream = upstreamApiError(error);
          if (!upstream) throw error;
          if (upstream.code === 'SERVICE_UNAVAILABLE') throw upstream;
          poolStates[index] = failedState(pool, 'failed', 'UPSTREAM_ERROR');
        }
      },
      signal,
    );

    return finalize(false);
  };
}

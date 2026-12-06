import type { components } from '../../../../apps/web/src/lib/api/schema';
import { ApiError, type Handler } from '../app';
import { computeBenchmark, tradeUnixSeconds } from '../domain/benchmark';
import { mapLimit } from '../domain/concurrency';
import { poolComparisonRequestSchema } from '../domain/normalize';
import {
  alignedPeerClose, buildPoolComparison, buildPoolComparisonV2, chooseMostFavorablePeer, chooseQualifiedPeer,
  evaluatePeerCandleV2, hasPeerCandleEnvelope, parsePeerCandidates, type PeerCandidate, type PeerOutcome,
} from '../domain/poolComparison';
import { UpstreamSchemaError, type PoolComparisonProvider } from '../providers/types';
import { tokenLabelsFromIncluded } from '../domain/tokenLabels';
import type { TokenLabelCache } from '../cache/tokenMetadataCache';
import { upstreamApiError, type WalletTradeLookup } from './walletTrades';

type UnavailableReason = components['schemas']['UnavailablePoolComparison']['reason'];
const OPTIONAL_CALL_BUDGET_MS = 3_000;

function recoverUpstream(error: unknown, signal: AbortSignal): void {
  signal.throwIfAborted();
  const upstream = upstreamApiError(error);
  if (!upstream) throw error;
  if (upstream.code === 'SERVICE_UNAVAILABLE') throw upstream;
}

export function createPoolComparisonHandler(lookup: WalletTradeLookup, provider: PoolComparisonProvider, { orientationVerified, labels }: { orientationVerified: boolean; labels?: TokenLabelCache }): Handler {
  return async (body, scope) => {
    const parsed = poolComparisonRequestSchema.safeParse(body);
    if (!parsed.success) throw new ApiError('INVALID_REQUEST');
    const { walletAddress, tradeId } = parsed.data;
    const version = parsed.data.comparisonVersion ?? 1;
    const trade = await lookup.resolve(walletAddress, tradeId, scope);
    const { signal } = scope;
    const unavailable = (reason: UnavailableReason) => {
      scope.analysisOutcome = 'unavailable';
      return { trade, comparison: { status: 'unavailable' as const, reason } };
    };
    const canStartOptionalCall = () => {
      signal.throwIfAborted();
      return (scope.remainingMs?.() ?? 0) >= OPTIONAL_CALL_BUDGET_MS;
    };

    if (!trade.poolAddress || !orientationVerified) return unavailable('PRIMARY_UNAVAILABLE');
    const actualPool = trade.poolAddress;
    let primaryRaw: unknown;
    try {
      signal.throwIfAborted();
      scope.upstreamCalls++;
      primaryRaw = await provider.poolOhlcv(actualPool, tradeUnixSeconds(trade), signal);
      signal.throwIfAborted();
    } catch (error) {
      recoverUpstream(error, signal);
      return unavailable('PRIMARY_UNAVAILABLE');
    }
    const primary = computeBenchmark(trade, primaryRaw, orientationVerified);
    if (primary.status !== 'available') return unavailable('PRIMARY_UNAVAILABLE');

    scope.deadlineFallback = () => unavailable('PEER_DATA_UNAVAILABLE');
    if (!canStartOptionalCall()) return unavailable('PEER_DATA_UNAVAILABLE');
    let candidates: PeerCandidate[];
    try {
      scope.upstreamCalls++;
      const raw = await provider.tokenPools(primary.baseMint, signal);
      signal.throwIfAborted();
      const eligible = parsePeerCandidates(raw, actualPool, primary, version === 2 ? 3 : 2);
      if (!eligible) throw new UpstreamSchemaError();
      if (labels) {
        const seededAt = Date.now();
        for (const label of tokenLabelsFromIncluded(raw)) labels.setLabel(label, seededAt);
      }
      candidates = eligible;
    } catch (error) {
      recoverUpstream(error, signal);
      return unavailable('PEER_DATA_UNAVAILABLE');
    }
    if (!candidates.length) return unavailable('NO_PEER_POOL');

    const beforeTimestamp = Date.parse(primary.referenceAt) / 1_000 - 1;
    const outcomes = await mapLimit(candidates, 2, async (candidate): Promise<PeerOutcome> => {
      if (!canStartOptionalCall()) return { status: 'skipped' };
      try {
        scope.upstreamCalls++;
        const raw = await provider.poolOhlcv(candidate.poolAddress, beforeTimestamp, signal, primary.baseMint);
        signal.throwIfAborted();
        if (version === 2) {
          return evaluatePeerCandleV2(candidate, raw, primary);
        }
        if (!hasPeerCandleEnvelope(raw)) throw new UpstreamSchemaError();
        const close = alignedPeerClose(raw, primary);
        return close === null ? { status: 'not_aligned' } : { status: 'qualified', candidate, close };
      } catch (error) {
        recoverUpstream(error, signal);
        return { status: 'failed' };
      }
    }, signal);

    if (version === 2) {
      const selection = chooseMostFavorablePeer(outcomes, primary.direction);
      if (selection.selected && selection.outcome) {
        const comparison = buildPoolComparisonV2({
          trade,
          primary,
          peer: selection.selected.candidate,
          peerClose: selection.selected.close,
          candidatesConsidered: candidates.length,
          candidatesQualified: selection.qualifiedCount,
          alternativesFailed: selection.failedCount,
          alternativeOutcome: selection.outcome,
          alternativesTiedAtBest: selection.alternativesTiedAtBest,
        });
        if (!comparison) return unavailable('PEER_DATA_UNAVAILABLE');
        scope.analysisOutcome = 'available';
        return { trade, comparison };
      }
      return unavailable(outcomes.some(({ status }) => status === 'failed' || status === 'skipped')
        ? 'PEER_DATA_UNAVAILABLE' : 'NO_ALIGNED_PEER_CANDLE');
    }

    const selected = chooseQualifiedPeer(outcomes);
    if (selected) {
      const comparison = buildPoolComparison(trade, primary, selected.candidate, selected.close);
      if (!comparison) return unavailable('PEER_DATA_UNAVAILABLE');
      scope.analysisOutcome = 'available';
      return { trade, comparison };
    }
    return unavailable(outcomes.some(({ status }) => status === 'failed' || status === 'skipped')
      ? 'PEER_DATA_UNAVAILABLE' : 'NO_ALIGNED_PEER_CANDLE');
  };
}

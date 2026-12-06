import { z } from 'zod';
import { ApiError, type Handler } from '../app';
import type { MetadataSnapshotCache } from '../cache/metadataSnapshotCache';
import type { TokenLabelCache } from '../cache/tokenMetadataCache';
import { parseMultiTokens, type TokenLabel } from '../domain/tokenLabels';
import { UpstreamSchemaError, type TokenMetadataProvider } from '../providers/types';
import { upstreamApiError } from './walletTrades';

const requestSchema = z.strictObject({ snapshotRef: z.string().min(22).max(64).regex(/^[A-Za-z0-9_-]+$/) });

export type TokenMetadataDeps = {
  labels: TokenLabelCache;
  snapshots: MetadataSnapshotCache;
  clock: () => number;
};

/**
 * Display-only labels for the mints behind one opaque, single-use reference. No wallet or trade lookup,
 * at most one upstream batch, no retry. An unknown, used or expired reference is an empty answer.
 */
export function createTokenMetadataHandler(provider: TokenMetadataProvider, deps: TokenMetadataDeps): Handler {
  return async (body, scope) => {
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) throw new ApiError('INVALID_REQUEST');
    const now = deps.clock();
    const mints = deps.snapshots.consume(parsed.data.snapshotRef, now);
    if (!mints || mints.length === 0) return { labels: [] };

    const known: TokenLabel[] = [];
    for (const mint of mints) {
      const hit = deps.labels.get(mint, now);
      if (hit?.kind === 'label') known.push(hit.label);
    }
    const toFetch = deps.labels.reserve(mints, now);
    if (toFetch.length === 0) return { labels: known };

    try {
      scope.signal.throwIfAborted();
      scope.upstreamCalls += 1;
      const raw = await provider.tokenMetadata(toFetch, scope.signal);
      scope.signal.throwIfAborted();
      const result = parseMultiTokens(raw, new Set(toFetch));
      if (!result) throw new UpstreamSchemaError();
      const at = deps.clock();
      for (const label of result.labels) deps.labels.setLabel(label, at);
      for (const mint of result.omitted) deps.labels.setOmission(mint, at);
      scope.analysisOutcome = 'available';
      return { labels: [...known, ...result.labels] };
    } catch (error) {
      deps.labels.release(toFetch, deps.clock());
      if (!scope.signal.aborted) for (const mint of toFetch) deps.labels.setTransient(mint, deps.clock());
      scope.signal.throwIfAborted();
      throw upstreamApiError(error) ?? error;
    } finally {
      deps.labels.release(toFetch, deps.clock());
    }
  };
}

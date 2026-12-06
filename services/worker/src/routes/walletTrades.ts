import { z } from 'zod';
import { ApiError, type Handler, type RequestScope } from '../app';
import { IsolateCache } from '../cache/isolateCache';
import type { MetadataSnapshotCache } from '../cache/metadataSnapshotCache';
import type { TokenLabelCache } from '../cache/tokenMetadataCache';
import { buildWalletTrades, normalizeWalletPage, walletAddressSchema, RAW_ROW_LIMIT, TRADE_LIMIT, type WalletTrades, type PoolTrade } from '../domain/normalize';
import { LABELS_PER_LIST, selectLabelMints, type TokenLabel } from '../domain/tokenLabels';
import {
  type MarketDataProvider, UpstreamAuthError, UpstreamSchemaError, UpstreamThrottledError,
  UpstreamTimeoutError, UpstreamUnavailableError,
} from '../providers/types';

const walletRequestSchema = z.strictObject({ walletAddress: walletAddressSchema });

export function upstreamApiError(error: unknown): ApiError | undefined {
  if (error instanceof UpstreamAuthError) return new ApiError('SERVICE_UNAVAILABLE');
  if (error instanceof UpstreamSchemaError) return new ApiError('UPSTREAM_SCHEMA');
  if (error instanceof UpstreamThrottledError) return new ApiError('UPSTREAM_THROTTLED', error.retryAfterSeconds);
  if (error instanceof UpstreamTimeoutError) return new ApiError('UPSTREAM_TIMEOUT');
  if (error instanceof UpstreamUnavailableError) return new ApiError('UPSTREAM_UNAVAILABLE');
  return undefined;
}

export type WalletTradeLookup = {
  list(walletAddress: string, scope: RequestScope): Promise<WalletTrades>;
  resolve(walletAddress: string, tradeId: string, scope: RequestScope): Promise<PoolTrade>;
};

type LookupOptions = { provider: MarketDataProvider; clock: () => number; envKey: string; cache?: IsolateCache<WalletTrades> };

export function createWalletTradeLookup({ provider, clock, envKey, cache = new IsolateCache<WalletTrades>() }: LookupOptions): WalletTradeLookup {

  async function page(wallet: string, cursor: string | undefined, rowBudget: number, scope: RequestScope) {
    scope.signal.throwIfAborted();
    scope.upstreamCalls++;
    try {
      const raw = await provider.walletTrades(wallet, cursor, scope.signal);
      scope.signal.throwIfAborted();
      return normalizeWalletPage(raw, rowBudget);
    } catch (error) {
      scope.signal.throwIfAborted();
      throw upstreamApiError(error) ?? error;
    }
  }

  async function fetchWallet(wallet: string, scope: RequestScope) {
    const asOf = new Date(clock()).toISOString();
    const first = await page(wallet, undefined, RAW_ROW_LIMIT, scope);
    const pages = [first];
    let partialError: ApiError | undefined;
    const unique = new Set(first.trades.map(trade => trade.id)).size;
    if (first.cursor && first.rawCount < RAW_ROW_LIMIT && unique < TRADE_LIMIT) {
      try {
        pages.push(await page(wallet, first.cursor, RAW_ROW_LIMIT - first.rawCount, scope));
      } catch (error) {
        if (!unique || !(error instanceof ApiError) || error.code === 'SERVICE_UNAVAILABLE' || scope.signal.aborted) throw error;
        partialError = error;
      }
    }
    const response = buildWalletTrades(wallet, asOf, pages, Boolean(partialError));
    cache.set(envKey, wallet, response, clock(), Boolean(partialError));
    return { response, partialError };
  }

  return {
    async list(wallet, scope) {
      const cached = cache.get(envKey, wallet, clock());
      if (cached) {
        scope.cacheHit = true;
        return cached.response;
      }
      return (await fetchWallet(wallet, scope)).response;
    },
    async resolve(wallet, tradeId, scope) {
      const cached = cache.get(envKey, wallet, clock());
      const cachedTrade = cached?.response.trades.find(trade => trade.id === tradeId);
      if (cachedTrade) {
        scope.cacheHit = true;
        return cachedTrade;
      }
      const { response, partialError } = await fetchWallet(wallet, scope);
      const trade = response.trades.find(entry => entry.id === tradeId);
      if (!trade) throw partialError ?? new ApiError('TRADE_NOT_FOUND');
      return trade;
    },
  };
}

export type LabelEnrichment = { labels: TokenLabelCache; snapshots: MetadataSnapshotCache; clock: () => number };

/**
 * Adds cached display labels and, when some mints are uncached, one opaque single-use reference.
 * Never awaits the provider and never touches trade data. Returns a new object: the cached list is shared.
 */
export function withTokenLabels(response: WalletTrades, enrichment: LabelEnrichment): WalletTrades {
  const now = enrichment.clock();
  const labels: TokenLabel[] = [];
  const misses: string[] = [];
  for (const mint of selectLabelMints(response.trades)) {
    const hit = enrichment.labels.get(mint, now);
    if (!hit) misses.push(mint);
    else if (hit.kind === 'label') labels.push(hit.label);
  }
  return {
    ...response,
    ...(labels.length ? { tokenLabels: labels.slice(0, LABELS_PER_LIST) } : {}),
    ...(misses.length ? { metadataRef: enrichment.snapshots.issue(misses, now) } : {}),
  };
}

export function createWalletTradesHandler(lookup: WalletTradeLookup, enrichment?: LabelEnrichment): Handler {
  return async (body, scope) => {
    const parsed = walletRequestSchema.safeParse(body);
    if (!parsed.success) throw new ApiError('INVALID_REQUEST');
    const response = await lookup.list(parsed.data.walletAddress, scope);
    return enrichment ? withTokenLabels(response, enrichment) : response;
  };
}

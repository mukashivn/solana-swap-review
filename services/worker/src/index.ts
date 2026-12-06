import { DirectionCache } from './cache/directionCache';
import { TradeBudget } from './providers/tradeBudget';
import { createApp, PAIR_POOL_COMPARISON_PATH, POOL_COMPARISON_PATH } from './app';
import { IsolateCache, makeEnvKey } from './cache/isolateCache';
import { MetadataSnapshotCache } from './cache/metadataSnapshotCache';
import { TokenLabelCache } from './cache/tokenMetadataCache';
import { getLiveApiKey, type Env } from './config';
import type { WalletTrades } from './domain/normalize';
import { createCoinGeckoProvider } from './providers/coingecko';
import { createPoolComparisonHandler } from './routes/poolComparison';
import { createPairPoolComparisonHandler } from './routes/pairPoolComparison';
import { createTokenMetadataHandler } from './routes/tokenMetadata';
import { createTradeAnalysisHandler } from './routes/tradeAnalysis';
import { createWalletTradeLookup, createWalletTradesHandler } from './routes/walletTrades';

// Share normalized DTOs, never request-scoped Cloudflare bindings.
const cache = new IsolateCache<WalletTrades>();
const labelCache = new TokenLabelCache();
const directionCache = new DirectionCache();
const tradeBudget = new TradeBudget();
const snapshotCache = new MetadataSnapshotCache();
const log = (entry: object) => console.info(JSON.stringify(entry));

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path !== '/api' && !path.startsWith('/api/')) return env.ASSETS.fetch(request);
    const poolComparisonEnabled = env.POOL_COMPARISON_ENABLED === 'true';
    const pairPoolComparisonEnabled = env.PAIR_POOL_COMPARISON_ENABLED === 'true';
    const runtimePoolDirectionEnabled = env.RUNTIME_DIRECTION_ENABLED === 'true';
    if (
      path === '/api/v1/health' ||
      (path === POOL_COMPARISON_PATH && !poolComparisonEnabled) ||
      (path === PAIR_POOL_COMPARISON_PATH && !pairPoolComparisonEnabled)
    ) {
      return createApp({
        clock: Date.now,
        liveEnabled: false,
        poolComparisonEnabled,
        pairPoolComparisonEnabled,
        runtimePoolDirectionEnabled,
        limiter: env.ANALYSIS_LIMITER,
        log,
      }).fetch(request);
    }
    const key = getLiveApiKey(env);
    const provider = key ? createCoinGeckoProvider(key) : undefined;
    const lookup = provider ? createWalletTradeLookup({ provider, clock: Date.now, envKey: makeEnvKey(true, 'coingecko'), cache }) : undefined;
    const enrichment = { labels: labelCache, snapshots: snapshotCache, clock: Date.now };
    const orientationVerified = env.COINGECKO_ORIENTATION_VERIFIED === 'true';
    return createApp({
      clock: Date.now, liveEnabled: !!provider, poolComparisonEnabled, pairPoolComparisonEnabled, runtimePoolDirectionEnabled, limiter: env.ANALYSIS_LIMITER, log,
      poolComparison: poolComparisonEnabled && provider && lookup
        ? createPoolComparisonHandler(lookup, provider, { orientationVerified, labels: labelCache }) : undefined,
      pairPoolComparison: pairPoolComparisonEnabled && provider ? createPairPoolComparisonHandler(provider, { labels: labelCache, runtimeDirection: runtimePoolDirectionEnabled, directionCache, tradeBudget }) : undefined,
      walletTrades: lookup ? createWalletTradesHandler(lookup, enrichment) : undefined,
      tokenMetadata: provider ? createTokenMetadataHandler(provider, enrichment) : undefined,
      tradeAnalysis: provider && lookup ? createTradeAnalysisHandler(lookup, provider, { orientationVerified }) : undefined,
    }).fetch(request);
  },
} satisfies ExportedHandler<Env>;

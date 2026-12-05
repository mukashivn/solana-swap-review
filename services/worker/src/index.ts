import { createApp, POOL_COMPARISON_PATH } from './app';
import { IsolateCache, makeEnvKey } from './cache/isolateCache';
import { getLiveApiKey, type Env } from './config';
import type { WalletTrades } from './domain/normalize';
import { createCoinGeckoProvider } from './providers/coingecko';
import { createPoolComparisonHandler } from './routes/poolComparison';
import { createTradeAnalysisHandler } from './routes/tradeAnalysis';
import { createWalletTradeLookup, createWalletTradesHandler } from './routes/walletTrades';

// Share normalized DTOs, never request-scoped Cloudflare bindings.
const cache = new IsolateCache<WalletTrades>();
const log = (entry: object) => console.info(JSON.stringify(entry));

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path !== '/api' && !path.startsWith('/api/')) return env.ASSETS.fetch(request);
    const poolComparisonEnabled = env.POOL_COMPARISON_ENABLED === 'true';
    if (path === '/api/v1/health' || (path === POOL_COMPARISON_PATH && !poolComparisonEnabled)) {
      return createApp({ clock: Date.now, liveEnabled: false, poolComparisonEnabled, limiter: env.ANALYSIS_LIMITER, log }).fetch(request);
    }
    const key = getLiveApiKey(env);
    const provider = key ? createCoinGeckoProvider(key) : undefined;
    const lookup = provider ? createWalletTradeLookup({ provider, clock: Date.now, envKey: makeEnvKey(true, 'coingecko'), cache }) : undefined;
    const orientationVerified = env.COINGECKO_ORIENTATION_VERIFIED === 'true';
    return createApp({
      clock: Date.now, liveEnabled: !!provider, poolComparisonEnabled, limiter: env.ANALYSIS_LIMITER, log,
      poolComparison: poolComparisonEnabled && provider && lookup
        ? createPoolComparisonHandler(lookup, provider, { orientationVerified }) : undefined,
      walletTrades: lookup ? createWalletTradesHandler(lookup) : undefined,
      tradeAnalysis: provider && lookup ? createTradeAnalysisHandler(lookup, provider, { orientationVerified }) : undefined,
    }).fetch(request);
  },
} satisfies ExportedHandler<Env>;

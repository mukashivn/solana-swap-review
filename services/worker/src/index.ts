import { createApp } from './app';
import { IsolateCache, makeEnvKey } from './cache/isolateCache';
import { getLiveApiKey, type Env } from './config';
import type { WalletTrades } from './domain/normalize';
import { createCoinGeckoProvider } from './providers/coingecko';
import { createTradeAnalysisHandler } from './routes/tradeAnalysis';
import { createWalletTradeLookup, createWalletTradesHandler } from './routes/walletTrades';

// Share normalized DTOs, never request-scoped Cloudflare bindings.
const cache = new IsolateCache<WalletTrades>();
const log = (entry: object) => console.info(JSON.stringify(entry));

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path !== '/api' && !path.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (path === '/api/v1/health') {
      return createApp({ clock: Date.now, liveEnabled: false, limiter: env.ANALYSIS_LIMITER, log }).fetch(request);
    }
    const key = getLiveApiKey(env);
    const provider = key ? createCoinGeckoProvider(key) : undefined;
    const lookup = provider ? createWalletTradeLookup({ provider, clock: Date.now, envKey: makeEnvKey(true, 'coingecko'), cache }) : undefined;
    return createApp({
      clock: Date.now, liveEnabled: !!provider, limiter: env.ANALYSIS_LIMITER, log,
      walletTrades: lookup ? createWalletTradesHandler(lookup) : undefined,
      tradeAnalysis: provider && lookup ? createTradeAnalysisHandler(lookup, provider, { orientationVerified: env.COINGECKO_ORIENTATION_VERIFIED === 'true' }) : undefined,
    }).fetch(request);
  },
} satisfies ExportedHandler<Env>;

import { createApp } from '../../src/app';
import { makeEnvKey } from '../../src/cache/isolateCache';
import { createTradeAnalysisHandler } from '../../src/routes/tradeAnalysis';
import { createWalletTradeLookup, createWalletTradesHandler } from '../../src/routes/walletTrades';
import { createSyntheticProvider, SYNTHETIC_CLOCK_MS } from '../fixtures/syntheticProvider';

const provider = createSyntheticProvider();
const clock = () => SYNTHETIC_CLOCK_MS;
const lookup = createWalletTradeLookup({ provider, clock, envKey: makeEnvKey(true, 'synthetic') });
const limiter = { limit: async () => ({ success: true }) };
const app = createApp({ clock, liveEnabled: true, limiter,
  walletTrades: createWalletTradesHandler(lookup),
  tradeAnalysis: createTradeAnalysisHandler(lookup, provider, { orientationVerified: true }),
});

export default {
  fetch(request, env) {
    const path = new URL(request.url).pathname;
    return path === '/api' || path.startsWith('/api/') ? app.fetch(request) : env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<{ ASSETS: Fetcher }>;

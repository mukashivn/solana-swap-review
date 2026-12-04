import { createApp } from '../../src/app';
import { makeEnvKey } from '../../src/cache/isolateCache';
import { createPoolComparisonHandler } from '../../src/routes/poolComparison';
import { createTradeAnalysisHandler } from '../../src/routes/tradeAnalysis';
import { createWalletTradeLookup, createWalletTradesHandler } from '../../src/routes/walletTrades';
import { createSyntheticProvider, SYNTHETIC_CLOCK_MS } from '../fixtures/syntheticProvider';

const provider = createSyntheticProvider();
const clock = () => SYNTHETIC_CLOCK_MS;
const lookup = createWalletTradeLookup({ provider, clock, envKey: makeEnvKey(true, 'synthetic') });
const limiter = { limit: async () => ({ success: true }) };
const buildApp = (poolComparisonEnabled: boolean) => createApp({ clock, liveEnabled: true, poolComparisonEnabled, limiter,
  walletTrades: createWalletTradesHandler(lookup),
  tradeAnalysis: createTradeAnalysisHandler(lookup, provider, { orientationVerified: true }),
  poolComparison: createPoolComparisonHandler(lookup, provider, { orientationVerified: true }),
});
const enabledApp = buildApp(true);
const disabledApp = buildApp(false);

export default {
  fetch(request, env) {
    const path = new URL(request.url).pathname;
    const app = env.POOL_COMPARISON_ENABLED === 'true' ? enabledApp : disabledApp;
    return path === '/api' || path.startsWith('/api/') ? app.fetch(request) : env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<{ ASSETS: Fetcher; POOL_COMPARISON_ENABLED?: string }>;

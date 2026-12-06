import { createApp, PAIR_POOL_COMPARISON_PATH, POOL_COMPARISON_PATH } from '../../src/app';
import { DirectionCache } from '../../src/cache/directionCache';
import { makeEnvKey } from '../../src/cache/isolateCache';
import { MetadataSnapshotCache } from '../../src/cache/metadataSnapshotCache';
import { TokenLabelCache } from '../../src/cache/tokenMetadataCache';
import { getLiveApiKey, type Env } from '../../src/config';
import { createCoinGeckoProvider } from '../../src/providers/coingecko';
import { TradeBudget } from '../../src/providers/tradeBudget';
import { createPairPoolComparisonHandler } from '../../src/routes/pairPoolComparison';
import { createPoolComparisonHandler } from '../../src/routes/poolComparison';
import { createTokenMetadataHandler } from '../../src/routes/tokenMetadata';
import { createTradeAnalysisHandler } from '../../src/routes/tradeAnalysis';
import { createWalletTradeLookup, createWalletTradesHandler } from '../../src/routes/walletTrades';
import { base, discovery, history, now, pools, quote } from '../fixtures/runtimeDirection';
import { createSyntheticProvider, SYNTHETIC_CLOCK_MS, SYNTHETIC_WALLETS } from '../fixtures/syntheticProvider';

const WSOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const ORCA = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
const RAY_CLMM = '3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv';
const RAY_AMM = '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2';
const PAIR_POOLS = new Set([ORCA, RAY_CLMM, RAY_AMM]);

const stats = {
  totalWithSentinel: 0,
  walletWithSentinel: 0,
  tradeDetailWithSentinel: 0,
  comparePoolsWithSentinel: 0,
  metadataWithSentinel: 0,
  metadataMaxMints: 0,
  discoverySearches: 0,
  ohlcvRequests: 0,
  runtimeTradeReads: 0,
  outboundBypassAttempted: 0,
};

// Test-controlled quota: let `allow` calls through, then refuse `deny` calls (the shared per-IP limiter).
const quotas = new Map<string, { allow: number; deny: number }>();
let labels = new TokenLabelCache();
let snapshots = new MetadataSnapshotCache();

const runtimePools = pools.slice(0, 3);
const runtimeLogs: Parameters<NonNullable<Parameters<typeof createApp>[0]['log']>>[0][] = [];
let runtimeScenario = false;
let runtimeNow = now;
let throttleNext = false;
const runtimeClock = () => runtimeNow;
let directionCache = new DirectionCache();
let tradeBudget = new TradeBudget(runtimeClock);

function runtimeTrades(poolAddress: string) {
  // Keep one negative verdict so the warm and expired-negative runs diverge.
  if (poolAddress === runtimePools[2]) return { data: [] };
  const close = 10 + pools.indexOf(poolAddress);
  const reverse = poolAddress === runtimePools[1];
  const latestClosedMidpoint = Math.floor(runtimeNow / 60_000) * 60_000 - 30_000;
  return {
    data: [{
      type: 'trade',
      attributes: {
        block_timestamp: new Date(latestClosedMidpoint).toISOString(),
        from_token_address: reverse ? quote : base,
        to_token_address: reverse ? base : quote,
        from_token_amount: reverse ? String(close) : '1',
        to_token_amount: reverse ? '1' : String(close),
        is_anomalous: false,
        tx_from_address: '5'.repeat(44),
        tx_hash: '7'.repeat(88),
        private_field: 'audit-raw-swap-payload-marker',
      },
    }],
  };
}

function makePairDiscoveryPayload() {
  return {
    data: [
      {
        type: 'pool',
        attributes: { address: ORCA },
        relationships: {
          base_token: { data: { type: 'token', id: `solana_${WSOL}` } },
          quote_token: { data: { type: 'token', id: `solana_${USDC}` } },
          dex: { data: { type: 'dex', id: 'orca' } },
        },
      },
      {
        type: 'pool',
        attributes: { address: RAY_CLMM },
        relationships: {
          base_token: { data: { type: 'token', id: `solana_${WSOL}` } },
          quote_token: { data: { type: 'token', id: `solana_${USDC}` } },
          dex: { data: { type: 'dex', id: 'raydium-clmm' } },
        },
      },
      {
        type: 'pool',
        attributes: { address: RAY_AMM },
        relationships: {
          base_token: { data: { type: 'token', id: `solana_${WSOL}` } },
          quote_token: { data: { type: 'token', id: `solana_${USDC}` } },
          dex: { data: { type: 'dex', id: 'raydium' } },
        },
      },
    ],
    included: [
      { type: 'token', id: `solana_${WSOL}`, attributes: { address: WSOL } },
      { type: 'token', id: `solana_${USDC}`, attributes: { address: USDC } },
      { type: 'dex', id: 'orca', attributes: { name: 'Orca' } },
      { type: 'dex', id: 'raydium-clmm', attributes: { name: 'Raydium (CLMM)' } },
      { type: 'dex', id: 'raydium', attributes: { name: 'Raydium' } },
    ],
  };
}

function makePairOhlcvPayload(poolAddress: string, beforeTimestamp: number) {
  const closePrice = poolAddress === ORCA ? 57.1 : poolAddress === RAY_CLMM ? 56.9 : 56.7;
  const ohlcv_list = Array.from({ length: 12 }, (_, idx) => {
    const openSec = beforeTimestamp - (idx + 1) * 60;
    return [openSec, closePrice, closePrice, closePrice, closePrice, 100];
  });
  return {
    meta: { base: { address: WSOL }, quote: { address: USDC } },
    data: { attributes: { ohlcv_list } },
  };
}

function createAuditedFetch(expectedSentinel: string): typeof fetch {
  const synthetic = createSyntheticProvider();
  return async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    if (url.origin !== 'https://pro-api.coingecko.com') {
      stats.outboundBypassAttempted += 1;
      throw new Error(`Refusing unexpected outbound host in audit stub: ${url.origin}`);
    }

    const headers = new Headers(init?.headers);
    const providedKey = headers.get('x-cg-pro-api-key');
    if (providedKey === expectedSentinel) {
      stats.totalWithSentinel += 1;
    }

    const prefix = '/api/v3/onchain/networks/solana';
    const route = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : url.pathname;
    const controller = new AbortController();

    const walletMatch = route.match(/^\/wallets\/([^/]+)\/trades$/);
    if (walletMatch) {
      if (providedKey === expectedSentinel) stats.walletWithSentinel += 1;
      const body = await synthetic.walletTrades(
        walletMatch[1]!,
        url.searchParams.get('cursor') ?? undefined,
        controller.signal,
      );
      return Response.json(body);
    }

    const tokenPoolsMatch = route.match(/^\/tokens\/([^/]+)\/pools$/);
    if (tokenPoolsMatch) {
      const mint = tokenPoolsMatch[1]!;
      if (runtimeScenario && (mint === base || mint === quote)) {
        stats.discoverySearches += 1;
        if (providedKey === expectedSentinel) stats.comparePoolsWithSentinel += 1;
        const payload = discovery();
        return Response.json({ ...payload, data: payload.data.slice(0, runtimePools.length) });
      }
      if (mint === WSOL || mint === USDC) {
        stats.discoverySearches += 1;
        if (providedKey === expectedSentinel) stats.comparePoolsWithSentinel += 1;
        return Response.json(makePairDiscoveryPayload());
      }
      if (providedKey === expectedSentinel) stats.tradeDetailWithSentinel += 1;
      const body = await synthetic.tokenPools(mint, controller.signal);
      return Response.json(body);
    }

    const ohlcvMatch = route.match(/^\/pools\/([^/]+)\/ohlcv\/minute$/);
    if (ohlcvMatch) {
      const poolAddress = ohlcvMatch[1]!;
      const beforeTimestamp = Number(url.searchParams.get('before_timestamp'));
      const token = url.searchParams.get('token') ?? undefined;
      if (runtimeScenario && runtimePools.includes(poolAddress)) {
        stats.ohlcvRequests += 1;
        if (providedKey === expectedSentinel) stats.comparePoolsWithSentinel += 1;
        return Response.json(history(poolAddress, beforeTimestamp));
      }
      if (PAIR_POOLS.has(poolAddress)) {
        stats.ohlcvRequests += 1;
        if (providedKey === expectedSentinel) stats.comparePoolsWithSentinel += 1;
        return Response.json(makePairOhlcvPayload(poolAddress, beforeTimestamp));
      }
      if (providedKey === expectedSentinel) stats.tradeDetailWithSentinel += 1;
      const body = await synthetic.poolOhlcv(poolAddress, beforeTimestamp, controller.signal, token);
      return Response.json(body);
    }

    const poolTradesMatch = route.match(/^\/pools\/([^/]+)\/trades$/);
    if (poolTradesMatch && runtimeScenario && runtimePools.includes(poolTradesMatch[1]!)) {
      stats.runtimeTradeReads += 1;
      if (Number(url.searchParams.get('per_page')) !== 20) {
        stats.outboundBypassAttempted += 1;
        return Response.json({ error: 'Unexpected trade page size' }, { status: 400 });
      }
      if (throttleNext) {
        throttleNext = false;
        return new Response(null, { status: 429, headers: { 'Retry-After': '90' } });
      }
      return Response.json(runtimeTrades(poolTradesMatch[1]!));
    }

    const multiMatch = route.match(/^\/tokens\/multi\/([^/]+)$/);
    if (multiMatch) {
      const mints = decodeURIComponent(multiMatch[1]!).split(',');
      if (providedKey === expectedSentinel) stats.metadataWithSentinel += 1;
      stats.metadataMaxMints = Math.max(stats.metadataMaxMints, mints.length);
      return Response.json({
        data: mints.map((address, idx) => ({
          type: 'token',
          attributes: { address, symbol: `SYN${idx}`, name: `Synthetic token ${idx}` },
        })),
      });
    }

    stats.outboundBypassAttempted += 1;
    return Response.json({ error: 'Unexpected upstream route' }, { status: 404 });
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/__audit/stats') {
      return Response.json({ ...stats, activeWallet: SYNTHETIC_WALLETS.active, runtimeLogs });
    }
    if (url.pathname === '/__audit/reset' && request.method === 'POST') {
      stats.totalWithSentinel = 0;
      stats.walletWithSentinel = 0;
      stats.tradeDetailWithSentinel = 0;
      stats.comparePoolsWithSentinel = 0;
      stats.metadataWithSentinel = 0;
      stats.metadataMaxMints = 0;
      stats.discoverySearches = 0;
      stats.ohlcvRequests = 0;
      stats.runtimeTradeReads = 0;
      stats.outboundBypassAttempted = 0;
      quotas.clear();
      runtimeLogs.length = 0;
      const raw = await request.text();
      const body = raw === '' ? {} : JSON.parse(raw) as { runtime?: boolean };
      runtimeScenario = body.runtime === true;
      runtimeNow = now;
      throttleNext = false;
      directionCache = new DirectionCache();
      tradeBudget = new TradeBudget(runtimeClock);
      labels = new TokenLabelCache();
      snapshots = new MetadataSnapshotCache();
      return Response.json({ ok: true });
    }
    if (url.pathname === '/__audit/runtime' && request.method === 'POST' && runtimeScenario) {
      const body = (await request.json()) as { advanceMs?: number; throttleNext?: boolean };
      if (typeof body.advanceMs !== 'number' || !Number.isSafeInteger(body.advanceMs) || body.advanceMs < 0) {
        return Response.json({ error: 'Invalid clock advance' }, { status: 400 });
      }
      runtimeNow += body.advanceMs;
      throttleNext = body.throttleNext === true;
      return Response.json({ ok: true });
    }
    if (url.pathname === '/__audit/quota' && request.method === 'POST') {
      const body = (await request.json()) as { allow?: number; deny?: number };
      quotas.set(request.headers.get('CF-Connecting-IP') || 'local', {
        allow: body.allow ?? Number.POSITIVE_INFINITY,
        deny: body.deny ?? 0,
      });
      return Response.json({ ok: true });
    }
    if (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }

    const apiKey = getLiveApiKey(env);
    const provider = apiKey ? createCoinGeckoProvider(apiKey, createAuditedFetch(apiKey)) : undefined;
    const clock = runtimeScenario ? runtimeClock : () => SYNTHETIC_CLOCK_MS;
    const lookup = provider
      ? createWalletTradeLookup({ provider, clock, envKey: makeEnvKey(true, 'synthetic') })
      : undefined;
    const poolComparisonEnabled = env.POOL_COMPARISON_ENABLED === 'true';
    const pairPoolComparisonEnabled = env.PAIR_POOL_COMPARISON_ENABLED === 'true';
    const runtimePoolDirectionEnabled = env.RUNTIME_DIRECTION_ENABLED === 'true';
    const enrichment = { labels, snapshots, clock };
    const limiter = {
      limit: async ({ key }: { key: string }) => {
        const quota = quotas.get(key);
        if (!quota) return { success: true };
        if (quota.allow > 0) {
          quota.allow -= 1;
          return { success: true };
        }
        if (quota.deny > 0) {
          quota.deny -= 1;
          return { success: false };
        }
        return { success: true };
      },
    };

    const app = createApp({
      clock,
      liveEnabled: Boolean(provider),
      poolComparisonEnabled,
      pairPoolComparisonEnabled,
      runtimePoolDirectionEnabled,
      limiter,
      log: runtimeScenario ? (entry) => {
        if (entry.route === 'pair-pool-comparison') runtimeLogs.push(entry);
      } : undefined,
      walletTrades: lookup ? createWalletTradesHandler(lookup, enrichment) : undefined,
      tokenMetadata: provider ? createTokenMetadataHandler(provider, enrichment) : undefined,
      tradeAnalysis: provider && lookup ? createTradeAnalysisHandler(lookup, provider, { orientationVerified: true }) : undefined,
      poolComparison:
        poolComparisonEnabled && provider && lookup
          ? createPoolComparisonHandler(lookup, provider, { orientationVerified: true, labels })
          : undefined,
      pairPoolComparison:
        pairPoolComparisonEnabled && provider
          ? createPairPoolComparisonHandler(provider, {
              clock,
              labels,
              runtimeDirection: runtimePoolDirectionEnabled,
              ...(runtimeScenario ? { registry: [], directionCache, tradeBudget } : {}),
            })
          : undefined,
    });

    const path = url.pathname;
    if (path === POOL_COMPARISON_PATH && !poolComparisonEnabled) {
      return app.fetch(request);
    }
    if (path === PAIR_POOL_COMPARISON_PATH && !pairPoolComparisonEnabled) {
      return app.fetch(request);
    }
    return app.fetch(request);
  },
} satisfies ExportedHandler<Env>;

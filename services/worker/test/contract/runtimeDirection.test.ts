import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { parse } from 'yaml';
import type { components } from '../../../../apps/web/src/lib/api/schema';
import { describe, expect, it, vi } from 'vitest';
import { createApp, PAIR_POOL_COMPARISON_PATH } from '../../src/app';
import { createPairPoolComparisonHandler } from '../../src/routes/pairPoolComparison';
import { unorderedPairKey, type OrientationRegistry } from '../../src/domain/pairComparison';
import { UpstreamThrottledError, UpstreamTimeoutError, type PoolSwapSample } from '../../src/providers/types';
import { base, quote, now, pools, discovery, history } from '../fixtures/runtimeDirection';

type Result = components['schemas']['PairComparisonResult'];
const openapi = parse(readFileSync(new URL('../../../../docs/openapi.yaml', import.meta.url), 'utf8'));
const ajv = addFormats(new Ajv2020({ strict: false }));
const validate = ajv.compile({ $ref: '#/components/schemas/PairComparisonResult', components: openapi.components });

const req = (windowMinutes: 15 | 60 = 15, reverse = false) => new Request(`https://worker.example${PAIR_POOL_COMPARISON_PATH}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.1' },
  body: JSON.stringify({ sellMint: reverse ? quote : base, buyMint: reverse ? base : quote, windowMinutes }),
});

const setup = (enabled: boolean, allowed = true, registry: OrientationRegistry = [], clock = () => now) => {
  const provider = { walletTrades: vi.fn(async () => null), tokenPools: vi.fn(async (_mint: string) => discovery()), poolOhlcv: vi.fn(async (pool: string, end: number) => history(pool, end)), poolTrades: vi.fn(async (_pool: string, _signal: AbortSignal): Promise<readonly PoolSwapSample[]> => []) };
  const log = vi.fn();
  const limiter = { limit: vi.fn(async () => ({ success: allowed })) };
  const app = createApp({ clock, log, limiter, liveEnabled: true, pairPoolComparisonEnabled: true,
    pairPoolComparison: createPairPoolComparisonHandler(provider, { clock, registry, runtimeDirection: enabled }) });
  return { app, log, provider, limiter };
};

describe('runtime pool direction contract', () => {
  it('keeps 005 payload and never reads history or trades for unknown pools when off', async () => {
    const { app, provider } = setup(false);
    const response = await app.fetch(req());
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const result = await response.json() as Result;
    expect(result.pools).toEqual([]);
    expect(result.notCompared).toHaveLength(pools.length);
    expect(result.notCompared.every(({ reason }) => reason === 'ORIENTATION_UNVERIFIED')).toBe(true);
    expect(provider.poolOhlcv).not.toHaveBeenCalled();
    expect(provider.poolTrades).not.toHaveBeenCalled();
  });
  it('checks at most three pools and explains an empty trade sample when enabled', async () => {
    const { app, provider, log } = setup(true);
    const response = await app.fetch(req());
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const result = await response.json() as Result;
    expect(validate(result), JSON.stringify(validate.errors)).toBe(true);
    expect(result.upstreamCalls).toBe(8);
    expect(result.pools).toEqual([]);
    expect(result.notCompared.map(({ reason }) => reason).sort()).toEqual(['NO_RECENT_SWAPS', 'NO_RECENT_SWAPS', 'NO_RECENT_SWAPS', 'RUNTIME_SELECTION_CAP', 'RUNTIME_SELECTION_CAP']);
    expect(provider.poolOhlcv).toHaveBeenCalledTimes(3);
    expect(provider.poolTrades).toHaveBeenCalledTimes(3);
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ upstreamCalls: 8 }));
  });
  it('keeps per-IP limiting on when enabled', async () => {
    const { app, provider } = setup(true, false);
    expect((await app.fetch(req())).status).toBe(429);
    expect(provider.tokenPools).not.toHaveBeenCalled();
  });
});

const sample = (fromMint: string, toMint: string, fromAmount: string, toAmount: string, timestampMs = now - 45_000): PoolSwapSample => ({
  timestampMs, fromMint, toMint, fromAmount, toAmount, anomalous: false,
});
const latest = Math.floor(now / 60_000) * 60_000;

describe('runtime pair integration', () => {
  it('ranks verified pools in both directions and reuses positives without promoting them', async () => {
    const { app, provider } = setup(true);
    provider.poolTrades.mockImplementation(async (pool) => {
      if (pool === pools[2]) return [sample(base, quote, '12', '1')];
      return [sample(base, quote, '1', String(10 + pools.indexOf(pool))), sample(quote, base, String(10 + pools.indexOf(pool)), '1')];
    });
    const forward = await (await app.fetch(req())).json() as Result;
    expect(forward.ranked).toBe(true);
    expect(forward.pools.map(({ poolAddress, directionSource }) => [poolAddress, directionSource])).toEqual([[pools[1], 'recent_swaps'], [pools[0], 'recent_swaps']]);
    expect(forward.notCompared).toContainEqual(expect.objectContaining({ poolAddress: pools[2], reason: 'SWAPS_DISAGREE' }));
    const reverse = await (await app.fetch(req(15, true))).json() as Result;
    expect(reverse.pools[0]).toMatchObject({ poolAddress: pools[0], directionSource: 'recent_swaps' });
    expect(reverse.notCompared).toContainEqual(expect.objectContaining({ poolAddress: pools[2], reason: 'SWAPS_DISAGREE' }));
    expect(provider.poolTrades.mock.calls.map(([pool]) => pool)).toEqual([...pools.slice(0, 3), pools[3]]);
    expect(provider.poolOhlcv.mock.calls.slice(3).map(([pool]) => pool)).toEqual([pools[0], pools[1], pools[3]]);
  });

  it('prefers recorded evidence regardless of reserve and never reads its trades', async () => {
    const registry: OrientationRegistry = [{ poolAddress: pools[4]!, pairKey: unorderedPairKey(base, quote), discoveryBaseMint: base, discoveryQuoteMint: quote, orientation: 'sell_is_base', config: { mode: 'base_literal' } }];
    const { app, provider } = setup(true, true, registry);
    const result = await (await app.fetch(req())).json() as Result;
    expect(result.pools).toEqual([expect.objectContaining({ poolAddress: pools[4], selectionOrder: 1, directionSource: 'recorded' })]);
    expect(provider.poolTrades.mock.calls.map(([pool]) => pool)).toEqual(pools.slice(0, 2));
  });

  it('does not label rejected recorded history as verified when its ordered metadata differs', async () => {
    const registry: OrientationRegistry = [{ poolAddress: pools[0]!, pairKey: unorderedPairKey(base, quote), discoveryBaseMint: base, discoveryQuoteMint: quote, orientation: 'sell_is_base', config: { mode: 'base_literal' } }];
    const { app, provider } = setup(true, true, registry);
    provider.poolOhlcv.mockImplementation(async (pool, end) => {
      const raw = history(pool, end);
      if (pool === pools[0]) [raw.meta.base.address, raw.meta.quote.address] = [quote, base];
      return raw;
    });
    const result = await (await app.fetch(req())).json() as Result;
    const row = result.pools.find(({ poolAddress }) => poolAddress === pools[0]);
    expect(row).toMatchObject({ status: 'failed', failureReason: 'ORIENTATION_UNVERIFIED', rank: null });
    expect(row).not.toHaveProperty('directionSource');
    expect(provider.poolTrades.mock.calls.map(([pool]) => pool)).not.toContain(pools[0]);
  });

  it('separates missing candles, history timeout and metadata mismatch', async () => {
    const { app, provider } = setup(true);
    provider.poolOhlcv.mockImplementation(async (pool, end) => {
      const raw = history(pool, end);
      if (pool === pools[0]) raw.data.attributes.ohlcv_list = [[end, 10, 10, 10, 10, 10]];
      if (pool === pools[1]) throw new UpstreamTimeoutError();
      if (pool === pools[2]) raw.meta.quote.address = pools[3]!;
      return raw;
    });
    const result = await (await app.fetch(req())).json() as Result;
    expect(result.pools).toEqual([
      expect.objectContaining({ poolAddress: pools[0], status: 'no_data', rank: null }),
      expect.objectContaining({ poolAddress: pools[1], status: 'failed', failureReason: 'UPSTREAM_ERROR' }),
    ]);
    expect(result.pools.every((row) => row.directionSource === undefined)).toBe(true);
    expect(result.notCompared).toContainEqual(expect.objectContaining({ poolAddress: pools[2], reason: 'CHECK_UNAVAILABLE' }));
    expect(provider.poolTrades).not.toHaveBeenCalled();
    expect(new Set([...result.pools, ...result.notCompared].map((row) => row.poolAddress)).size).toBe(5);
  });

  it.each(['discovery', 'history'] as const)('applies %s 429 to the rest of the request and subsequent comparisons', async (stage) => {
    let time = now;
    const { app, provider } = setup(true, true, [], () => time);
    if (stage === 'discovery') provider.tokenPools.mockRejectedValueOnce(new UpstreamThrottledError(90));
    else provider.poolOhlcv.mockRejectedValueOnce(new UpstreamThrottledError(90));
    const first = await app.fetch(req());
    expect(first.status).toBe(200);
    expect(provider.poolTrades).not.toHaveBeenCalled();
    expect((await first.json() as Result).notCompared).toContainEqual(expect.objectContaining({ reason: 'CHECK_SKIPPED' }));
    time += 89_999;
    await app.fetch(req());
    expect(provider.poolTrades).not.toHaveBeenCalled();
    time++;
    await app.fetch(req());
    expect(provider.poolTrades).toHaveBeenCalledTimes(3);
  });

  it('does not reuse a 15-minute negative for a 60-minute window', async () => {
    const { app, provider } = setup(true);
    provider.poolOhlcv.mockImplementation(async (pool, end) => {
      const raw = history(pool, end);
      const price = 10 + pools.indexOf(pool);
      raw.data.attributes.ohlcv_list.push([end - 1800, price, price, price, price, 10]);
      return raw;
    });
    provider.poolTrades.mockImplementation(async (pool) => [sample(base, quote, '1', String(10 + pools.indexOf(pool)), latest - 1_790_000)]);
    expect((await (await app.fetch(req())).json() as Result).notCompared).toContainEqual(expect.objectContaining({ poolAddress: pools[0], reason: 'NO_RECENT_SWAPS' }));
    expect((await (await app.fetch(req(60))).json() as Result).pools).toContainEqual(expect.objectContaining({ poolAddress: pools[0], directionSource: 'recent_swaps' }));
    expect(provider.poolTrades).toHaveBeenCalledTimes(6);
  });

  it('drops late swaps without caching, and dispatches in slot order despite reversed candle response order', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(now);
      const { app, provider } = setup(true, true, [], Date.now);
      const starts: string[] = [];
      let inFlight = 0, peak = 0;
      provider.poolOhlcv.mockImplementation(async (pool, end) => {
        peak = Math.max(peak, ++inFlight);
        await new Promise((resolve) => setTimeout(resolve, pool === pools[0] ? 800 : 50));
        --inFlight;
        return history(pool, end);
      });
      provider.poolTrades.mockImplementation(async (pool) => {
        starts.push(pool);
        peak = Math.max(peak, ++inFlight);
        await new Promise((resolve) => setTimeout(resolve, 2900));
        --inFlight;
        return [sample(base, quote, '1', String(10 + pools.indexOf(pool)))];
      });
      const started = Date.now();
      const p = app.fetch(req()).then(async (response) => ({ result: await response.json() as Result, elapsed: Date.now() - started }));
      await vi.advanceTimersByTimeAsync(6000);
      const { result, elapsed } = await p;
      expect(elapsed).toBe(6000);
      expect(peak).toBe(2);
      expect(starts).toEqual(pools.slice(0, 3));
      expect(result.notCompared).toContainEqual(expect.objectContaining({ poolAddress: pools[2], reason: 'CHECK_SKIPPED' }));
      await vi.advanceTimersByTimeAsync(1000);
      const repeat = app.fetch(req());
      await vi.advanceTimersByTimeAsync(6000);
      await repeat;
      expect(starts).toEqual([...pools.slice(0, 3), pools[2]]);
    } finally { vi.useRealTimers(); }
  });
});

it('keeps the typical added fixture latency within 1.5s and preserves final cutoff', async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(now);
    const measure = async (enabled: boolean) => {
      const { app, provider } = setup(enabled, true, [], Date.now);
      provider.tokenPools.mockImplementation(async () => {
        await new Promise((done) => setTimeout(done, 100));
        return discovery();
      });
      provider.poolOhlcv.mockImplementation(async (pool, end) => {
        await new Promise((done) => setTimeout(done, 150));
        return history(pool, end);
      });
      provider.poolTrades.mockImplementation(async () => {
        await new Promise((done) => setTimeout(done, 300));
        return [];
      });
      const started = Date.now();
      const pending = app.fetch(req()).then(() => Date.now() - started);
      await vi.advanceTimersByTimeAsync(1_500);
      return pending;
    };
    expect(await measure(true) - await measure(false)).toBeLessThanOrEqual(1_500);

    const { app, provider } = setup(true, true, [], Date.now);
    provider.poolOhlcv.mockImplementation(() => new Promise(() => {}));
    const pending = app.fetch(req());
    await vi.advanceTimersByTimeAsync(10_000);
    const response = await pending;
    expect(response.status).toBe(200);
    const result = await response.json() as Result;
    expect(result.upstreamCalls).toBe(4);
    expect(result.pools.every(({ status, failureReason }) => status === 'skipped' && failureReason === 'DEADLINE')).toBe(true);
    expect(provider.poolTrades).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

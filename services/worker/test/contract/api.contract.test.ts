import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { createApp } from '../../src/app';
import { makeEnvKey } from '../../src/cache/isolateCache';
import { UpstreamAuthError, UpstreamSchemaError, UpstreamThrottledError, UpstreamTimeoutError, UpstreamUnavailableError } from '../../src/providers/types';
import { createTradeAnalysisHandler } from '../../src/routes/tradeAnalysis';
import { createWalletTradeLookup, createWalletTradesHandler } from '../../src/routes/walletTrades';
import { createSyntheticProvider, SYNTHETIC_CLOCK_MS, SYNTHETIC_TRADE_IDS as ids, SYNTHETIC_WALLETS as wallets } from '../fixtures/syntheticProvider';

const openapi = parse(readFileSync(new URL('../../../../docs/openapi.yaml', import.meta.url), 'utf8'));
const ajv = addFormats(new Ajv2020({ strict: false }));
const jsonSchema = (path: string, method: 'get' | 'post') => ajv.compile({
  components: openapi.components, ...openapi.paths[path][method].responses['200'].content['application/json'].schema,
});
const validates = { '/health': jsonSchema('/health', 'get'), '/wallet-trades': jsonSchema('/wallet-trades', 'post'), '/trade-analysis': jsonSchema('/trade-analysis', 'post') };
const validateError = ajv.compile({ components: openapi.components, $ref: '#/components/schemas/ErrorEnvelope' });

function setup({ liveEnabled = true, rateAllowed = true, orientationVerified = true, poolComparisonEnabled = false, pairPoolComparisonEnabled = false }: {
  liveEnabled?: boolean; rateAllowed?: boolean; orientationVerified?: boolean; poolComparisonEnabled?: boolean; pairPoolComparisonEnabled?: boolean;
} = {}) {
  const synthetic = createSyntheticProvider();
  const provider = { walletTrades: vi.fn(synthetic.walletTrades), poolOhlcv: vi.fn(synthetic.poolOhlcv) };
  let now = SYNTHETIC_CLOCK_MS;
  const clock = () => now;
  const advance = (elapsed: number) => { now += elapsed; };
  const lookup = createWalletTradeLookup({ provider, clock, envKey: makeEnvKey(liveEnabled, 'synthetic') });
  const app = createApp({ clock, liveEnabled, limiter: { async limit() { return { success: rateAllowed }; } },
    walletTrades: createWalletTradesHandler(lookup), tradeAnalysis: createTradeAnalysisHandler(lookup, provider, { orientationVerified }),
    poolComparisonEnabled, pairPoolComparisonEnabled,
  });
  const send = (path: string, init?: RequestInit) => app.fetch(new Request(`https://worker.example${path}`, init));
  const post = (path: string, value: unknown) => send(`/api/v1${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  const list = (walletAddress: string = wallets.active) => post('/wallet-trades', { walletAddress });
  const analyze = (tradeId: string, walletAddress: string = wallets.active) => post('/trade-analysis', { walletAddress, tradeId });
  return { send, post, list, analyze, provider, advance };
}

function assertHeaders(res: Response) {
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
}

async function assertOk(res: Response, path: keyof typeof validates) {
  assertHeaders(res);
  expect(res.status).toBe(200);
  const json = await res.json();
  const validate = validates[path];
  expect(validate(json), JSON.stringify(validate.errors)).toBe(true);
  return json;
}

async function assertError(res: Response, status: number, code: string) {
  assertHeaders(res);
  expect(res.status).toBe(status);
  const json = await res.json();
  expect(validateError(json), JSON.stringify(validateError.errors)).toBe(true);
  expect(json).toMatchObject({ error: { code } });
  return res;
}

describe('API transport and wallet list contract', () => {
  it('serves liveness without provider calls and returns safe JSON on unknown route or method', async () => {
    const { send, provider } = setup({ liveEnabled: false });
    expect(await assertOk(await send('/api/v1/health'), '/health')).toEqual({ status: 'ok' });
    await assertError(await send('/api/unknown'), 404, 'NOT_FOUND');
    expect((await assertError(await send('/api/v1/wallet-trades'), 405, 'METHOD_NOT_ALLOWED')).headers.get('allow')).toBe('POST');
    expect((await assertError(await send('/api/v1/health', { method: 'POST' }), 405, 'METHOD_NOT_ALLOWED')).headers.get('allow')).toBe('GET');
    expect(provider.walletTrades).not.toHaveBeenCalled();
  });

  it('validates additive /health features against OpenAPI for POOL=false+PAIR=true and both enabled', async () => {
    const pairOnly = setup({ poolComparisonEnabled: false, pairPoolComparisonEnabled: true });
    expect(await assertOk(await pairOnly.send('/api/v1/health'), '/health')).toEqual({
      status: 'ok',
      features: { pairPoolComparison: true },
    });

    const both = setup({ poolComparisonEnabled: true, pairPoolComparisonEnabled: true });
    expect(await assertOk(await both.send('/api/v1/health'), '/health')).toEqual({
      status: 'ok',
      features: { poolComparison: true, pairPoolComparison: true },
    });
  });

  it('rejects non-JSON, malformed JSON, oversize, extra fields and bad Base58 before provider calls', async () => {
    const { send, post, provider } = setup();
    const raw = (body: string, type = 'application/json') => send('/api/v1/wallet-trades', { method: 'POST', headers: { 'Content-Type': type }, body });
    await assertError(await raw('{', 'text/plain'), 400, 'INVALID_REQUEST');
    await assertError(await raw('{'), 400, 'INVALID_REQUEST');
    await assertError(await raw('x'.repeat(2049)), 413, 'TOO_LARGE');
    await assertError(await post('/wallet-trades', { walletAddress: wallets.active, page: 2 }), 400, 'INVALID_REQUEST');
    await assertError(await post('/wallet-trades', { walletAddress: '2'.repeat(32) }), 400, 'INVALID_REQUEST');
    expect(provider.walletTrades).not.toHaveBeenCalled();
  });

  it('checks quota and live switch without contacting provider', async () => {
    const limited = setup({ rateAllowed: false });
    await assertError(await limited.list(), 429, 'RATE_LIMITED');
    expect(limited.provider.walletTrades).not.toHaveBeenCalled();
    const offline = setup({ liveEnabled: false });
    await assertError(await offline.analyze(ids.buyWorse), 503, 'SERVICE_UNAVAILABLE');
    expect(offline.provider.walletTrades).not.toHaveBeenCalled();
  });

  it('returns normalized indexed rows, bounded and empty results conforming to OpenAPI', async () => {
    const { list, provider, advance } = setup();
    const sample = await assertOk(await list(), '/wallet-trades');
    expect(sample).toMatchObject({ walletAddress: wallets.active, network: 'solana', trades: [{ id: ids.buyWorse }, { id: ids.sellWorse }, { id: ids.sellBetter }, { id: ids.noPool }, { id: ids.unsupportedPair }, { id: ids.noRecentCandle }, { id: ids.marketUnavailable }] });
    const capped = await assertOk(await list(wallets.capped), '/wallet-trades') as { trades: unknown[]; coverage: { capped: boolean } };
    expect(capped.trades).toHaveLength(30);
    expect(capped.coverage.capped).toBe(true);
    expect(await assertOk(await list(wallets.empty), '/wallet-trades')).toMatchObject({ trades: [], coverage: { capped: false, warnings: [] } });
    advance(29_999);
    expect(await assertOk(await list(), '/wallet-trades')).toEqual(sample);
    expect(provider.walletTrades).toHaveBeenCalledTimes(3);
    advance(1);
    expect(await assertOk(await list(), '/wallet-trades')).toMatchObject({ coverage: { asOf: new Date(SYNTHETIC_CLOCK_MS + 30_000).toISOString() } });
    expect(provider.walletTrades).toHaveBeenCalledTimes(4);
  });

  it('limits total raw input and stops after a page fills the display cap', async () => {
    const { list, provider } = setup();
    const sample = await createSyntheticProvider().walletTrades(wallets.active, undefined, new AbortController().signal) as { data: Array<{id: string}> };
    const first = sample.data[0];
    provider.walletTrades.mockResolvedValueOnce({ data: Array(99).fill(first), meta: { next_cursor: 'second' } })
      .mockResolvedValueOnce({ data: [{ ...first, id: 'row-100' }, { ...first, id: 'row-101' }] });
    expect(await assertOk(await list(), '/wallet-trades')).toMatchObject({
      trades: [{ id: 'row-100' }, { id: first.id }], coverage: { capped: true, warnings: [] },
    });
    const filled = Array.from({ length: 30 }, (_, index) => ({ ...first, id: `id-${index}` }));
    provider.walletTrades.mockResolvedValueOnce({ data: filled, meta: { next_cursor: 'unread' } });
    expect(await assertOk(await list(wallets.capped), '/wallet-trades')).toMatchObject({ coverage: { capped: true } });
    expect(provider.walletTrades).toHaveBeenCalledTimes(3);
  });

  it('surfaces the page-two error when page one contains no rows and does not cache false emptiness', async () => {
    const { list, provider } = setup();
    provider.walletTrades.mockResolvedValueOnce({ data: [], meta: { next_cursor: 'second' } })
      .mockRejectedValueOnce(new UpstreamThrottledError(17));
    expect((await assertError(await list(), 503, 'UPSTREAM_THROTTLED')).headers.get('retry-after')).toBe('17');
    expect(await assertOk(await list(), '/wallet-trades')).toMatchObject({ trades: [{ id: ids.buyWorse }, { id: ids.sellWorse },
      { id: ids.sellBetter }, { id: ids.noPool }, { id: ids.unsupportedPair }, { id: ids.noRecentCandle }, { id: ids.marketUnavailable }] });
    expect(provider.walletTrades).toHaveBeenCalledTimes(3);
  });

  it('does not mask page-two entitlement failure with partial results', async () => {
    const { list, provider } = setup();
    provider.walletTrades.mockResolvedValueOnce({ data: [], meta: { next_cursor: 'second' } })
      .mockRejectedValueOnce(new UpstreamAuthError());
    await assertError(await list(), 503, 'SERVICE_UNAVAILABLE');
    expect(provider.walletTrades).toHaveBeenCalledTimes(2);
  });

  it('returns typed first-page errors and sanitized throttling guidance', async () => {
    const { list, provider } = setup();
    await assertError(await list(wallets.malformed), 502, 'UPSTREAM_SCHEMA');
    await assertError(await list(wallets.timeout), 504, 'UPSTREAM_TIMEOUT');
    await assertError(await list(wallets.auth), 503, 'SERVICE_UNAVAILABLE');
    expect((await assertError(await list(wallets.throttled), 503, 'UPSTREAM_THROTTLED')).headers.get('retry-after')).toBe('21');
    provider.walletTrades.mockRejectedValueOnce(new UpstreamUnavailableError());
    await assertError(await list(), 502, 'UPSTREAM_UNAVAILABLE');
  });
});

describe('wallet-bound analysis contract', () => {
  it.each([[ids.buyWorse, 'buy_base', '10.2'], [ids.sellWorse, 'sell_base', '9.8']])('resolves and benchmarks %s', async (id, direction, executedPrice) => {
    const { analyze, provider } = setup();
    expect(await assertOk(await analyze(id), '/trade-analysis')).toMatchObject({ trade: { id }, analysis: { status: 'available', direction, executedPrice, referencePrice: '10', gapBps: '200' } });
    expect(provider.walletTrades).toHaveBeenCalledTimes(1);
    expect(provider.poolOhlcv).toHaveBeenCalledTimes(1);
  });

  it('limits a cold detail to two wallet pages plus one authoritative pool call, and reuses cached trade', async () => {
    const { analyze, provider } = setup();
    const sample = await createSyntheticProvider().walletTrades(wallets.active, undefined, new AbortController().signal) as { data: unknown[] };
    provider.walletTrades.mockResolvedValueOnce({ data: [], meta: { next_cursor: 'x+y/=?&' } })
      .mockResolvedValueOnce({ ...sample, meta: { next_cursor: 'third-page-never-read' } });
    const analyzed = await assertOk(await analyze(ids.buyWorse), '/trade-analysis') as { trade: { poolAddress: string; occurredAt: string } };
    expect(provider.walletTrades.mock.calls.map(([address, cursor]) => [address, cursor])).toEqual([[wallets.active, undefined], [wallets.active, 'x+y/=?&']]);
    expect(provider.poolOhlcv.mock.calls.map(([pool, timestamp]) => [pool, timestamp])).toEqual([[analyzed.trade.poolAddress, Math.floor(Date.parse(analyzed.trade.occurredAt) / 1000)]]);
    await assertOk(await analyze(ids.sellWorse), '/trade-analysis');
    expect(provider.walletTrades).toHaveBeenCalledTimes(2);
  });

  it('round-trips opaque IDs at 240 Unicode code points and rejects 241', async () => {
    const { list, analyze, provider } = setup();
    const id = '𠮷'.repeat(240);
    const sample = await createSyntheticProvider().walletTrades(wallets.active, undefined, new AbortController().signal) as { data: Array<{id: string}> };
    provider.walletTrades.mockResolvedValueOnce({ data: [{ ...sample.data[0], id }] });
    expect(await assertOk(await list(), '/wallet-trades')).toMatchObject({ trades: [{ id }] });
    expect(await assertOk(await analyze(id), '/trade-analysis')).toMatchObject({ trade: { id } });
    await assertError(await analyze(`${id}𠮷`), 400, 'INVALID_REQUEST');
    expect(provider.walletTrades).toHaveBeenCalledTimes(1);
  });

  it('rejects caller-supplied benchmark inputs without contacting provider', async () => {
    const { post, provider } = setup();
    for (const field of ['poolAddress', 'price', 'timestamp']) {
      await assertError(await post('/trade-analysis', { walletAddress: wallets.active, tradeId: ids.buyWorse, [field]: 'caller-value' }), 400, 'INVALID_REQUEST');
    }
    expect(provider.walletTrades).not.toHaveBeenCalled();
  });

  it('rechecks bounded search on cache miss and distinguishes complete miss from incomplete search', async () => {
    const { list, analyze, provider } = setup();
    await assertOk(await list(), '/wallet-trades');
    await assertError(await analyze('unknown'), 404, 'TRADE_NOT_FOUND');
    expect(provider.walletTrades).toHaveBeenCalledTimes(2);
    const res = await assertOk(await list(wallets.partial), '/wallet-trades');
    expect(res).toMatchObject({ coverage: { capped: true, warnings: ['SEARCH_PARTIAL'] } });
    expect(JSON.stringify(res)).not.toContain('opaque+cursor');
    await assertError(await analyze('missing', wallets.partial), 502, 'UPSTREAM_UNAVAILABLE');
    expect(provider.walletTrades).toHaveBeenCalledTimes(6);
    expect(provider.poolOhlcv).not.toHaveBeenCalled();
  });

  it.each([
    [ids.noPool, 'NO_POOL'], [ids.unsupportedPair, 'UNSUPPORTED_PAIR'],
    [ids.noRecentCandle, 'NO_RECENT_PRE_TRADE_CANDLE'], [ids.marketUnavailable, 'MARKET_DATA_UNAVAILABLE'],
  ])('preserves trade when reference is unavailable for %s', async (id, reason) => {
    const { analyze, provider } = setup();
    expect(await assertOk(await analyze(id), '/trade-analysis')).toMatchObject({ trade: { id }, analysis: { status: 'unavailable', reason } });
    expect(provider.poolOhlcv).toHaveBeenCalledTimes(id === ids.noPool ? 0 : 1);
  });

  it('does not use unverified orientation', async () => {
    const { analyze, provider } = setup({ orientationVerified: false });
    expect(await assertOk(await analyze(ids.buyWorse), '/trade-analysis')).toMatchObject({ analysis: { status: 'unavailable', reason: 'UNSUPPORTED_PAIR' } });
    expect(provider.poolOhlcv).not.toHaveBeenCalled();
  });

  it('preserves a resolved trade if the overall deadline expires during market data fetch', async () => {
    vi.useFakeTimers();
    try {
      const { analyze, provider } = setup();
      let marketSignal: AbortSignal | undefined;
      provider.poolOhlcv.mockImplementationOnce((_pool, _timestamp, signal) => {
        marketSignal = signal;
        return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      });
      const response = analyze(ids.buyWorse);
      await vi.advanceTimersByTimeAsync(7_999);
      expect(marketSignal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(marketSignal?.aborted).toBe(true);
      expect(await assertOk(await response, '/trade-analysis')).toMatchObject({
        trade: { id: ids.buyWorse }, analysis: { status: 'unavailable', reason: 'MARKET_DATA_UNAVAILABLE' },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('degrades non-auth OHLCV timeouts, throttling and schema errors, but surfaces auth failures', async () => {
    const { analyze, provider } = setup();
    for (const error of [new UpstreamTimeoutError(), new UpstreamThrottledError(15), new UpstreamSchemaError()]) {
      provider.poolOhlcv.mockRejectedValueOnce(error);
      expect(await assertOk(await analyze(ids.buyWorse), '/trade-analysis')).toMatchObject({
        trade: { id: ids.buyWorse }, analysis: { status: 'unavailable', reason: 'MARKET_DATA_UNAVAILABLE' },
      });
    }
    provider.poolOhlcv.mockRejectedValueOnce(new UpstreamAuthError());
    await assertError(await analyze(ids.buyWorse), 503, 'SERVICE_UNAVAILABLE');
    await assertError(await analyze(ids.buyWorse, wallets.auth), 503, 'SERVICE_UNAVAILABLE');
  });
});

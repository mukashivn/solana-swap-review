import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import bs58 from 'bs58';
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import type { operations } from '../../../../apps/web/src/lib/api/schema';
import { createApp } from '../../src/app';
import { makeEnvKey } from '../../src/cache/isolateCache';
import { UpstreamAuthError, UpstreamThrottledError, UpstreamTimeoutError, UpstreamUnavailableError } from '../../src/providers/types';
import { createPoolComparisonHandler } from '../../src/routes/poolComparison';
import { createTradeAnalysisHandler } from '../../src/routes/tradeAnalysis';
import { createWalletTradeLookup } from '../../src/routes/walletTrades';
import {
  createSyntheticProvider, SYNTHETIC_CLOCK_MS, SYNTHETIC_COMPARISON_TRADE_IDS as comparisonIds,
  SYNTHETIC_TRADE_IDS as ids, SYNTHETIC_WALLETS as wallets,
} from '../fixtures/syntheticProvider';

type ComparisonResponse = operations['comparePools']['responses'][200]['content']['application/json'];

const openapi = parse(readFileSync(new URL('../../../../docs/openapi.yaml', import.meta.url), 'utf8'));
const ajv = addFormats(new Ajv2020({ strict: false }));
const operation = openapi.paths['/pool-comparison'].post;
const responseValidator = (status: number) => {
  const response = operation.responses[status] ?? operation.responses.default;
  const contract = response.$ref ? openapi.components.responses[response.$ref.split('/').at(-1)] : response;
  return ajv.compile({ components: openapi.components, ...contract.content['application/json'].schema });
};
const path = '/api/v1/pool-comparison';
const key = (seed: number) => bs58.encode(new Uint8Array(32).fill(seed));
const input = { walletAddress: key(1), tradeId: 'synthetic-buy-worse' };
const request = (url: string, body: unknown = input) => new Request(`https://worker.example${url}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.1' }, body: JSON.stringify(body),
});

async function assertResponse(res: Response, status: 200): Promise<ComparisonResponse>;
async function assertResponse(res: Response, status: number): Promise<unknown>;
async function assertResponse(res: Response, status: number) {
  expect(operation.operationId).toBe('comparePools');
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.status).toBe(status);
  const body = await res.json();
  const validate = responseValidator(status);
  expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
  return body;
}

async function assertError(res: Response, status: number, code: string) {
  expect(await assertResponse(res, status)).toMatchObject({ error: { code } });
  return res;
}

describe('pool comparison transport', () => {
  it('dispatches a flagged comparison through the shared limiter', async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const poolComparison = vi.fn(async () => ({}));
    const options = { clock: Date.now, liveEnabled: true, poolComparisonEnabled: true, limiter: { limit }, poolComparison };
    const app = createApp(options);
    expect((await assertError(await app.fetch(request(path)), 429, 'RATE_LIMITED')).headers.get('retry-after')).toBe('60');
    await assertError(await app.fetch(request('/api/v1/trade-analysis')), 429, 'RATE_LIMITED');
    expect(limit.mock.calls).toEqual([[{ key: '192.0.2.1' }], [{ key: '192.0.2.1' }]]);
    expect(poolComparison).not.toHaveBeenCalled();
  });
});

function setup({ enabled = true, liveEnabled = true, orientationVerified = true } = {}) {
  const synthetic = createSyntheticProvider();
  const provider = { walletTrades: vi.fn(synthetic.walletTrades), poolOhlcv: vi.fn(synthetic.poolOhlcv), tokenPools: vi.fn(synthetic.tokenPools) };
  let now = SYNTHETIC_CLOCK_MS;
  const clock = () => now;
  const advance = (elapsed: number) => { now += elapsed; };
  const lookup = createWalletTradeLookup({ provider, clock, envKey: makeEnvKey(liveEnabled, 'synthetic') });
  const limit = vi.fn(async () => ({ success: true }));
  const log = vi.fn();
  const app = createApp({ clock, liveEnabled, poolComparisonEnabled: enabled, limiter: { limit }, log,
    tradeAnalysis: createTradeAnalysisHandler(lookup, provider, { orientationVerified }),
    poolComparison: createPoolComparisonHandler(lookup, provider, { orientationVerified }),
  });
  const compare = (tradeId: string = ids.buyWorse, walletAddress: string = wallets.active) => app.fetch(request(path, { walletAddress, tradeId }));
  const assertNoUpstream = () => Object.values(provider).forEach(method => expect(method).not.toHaveBeenCalled());
  return { app, provider, advance, limit, log, compare, assertNoUpstream };
}

const actual = key(13), base = key(11), quote = key(12);
const first = key(61), second = key(62), third = key(63);
const minute = Date.parse('2026-01-01T12:00:00.000Z') / 1_000;
const linked = (id: string) => ({ data: { type: 'token', id } });
const peers = (...addresses: string[]) => ({
  data: addresses.map(address => ({ type: 'pool', attributes: { address }, relationships: { base_token: linked('B'), quote_token: linked('Q') } })),
  included: [['B', base], ['Q', quote]].map(([id, address]) => ({ type: 'token', id, attributes: { address } })),
});
const candle = (close: number, start = minute) => ({
  data: { attributes: { ohlcv_list: [[start, close, close, close, close, 10]] } },
  meta: { base: { address: base }, quote: { address: quote } },
});
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(ok => { resolve = ok; });
  return { promise, resolve };
}

async function assertAvailable(res: Response) {
  const { comparison } = await assertResponse(res, 200);
  if (comparison.status !== 'available') throw new Error(`Expected available comparison, received ${comparison.reason}`);
  return comparison;
}

async function assertUnavailable(res: Response, reason: string) {
  const body = await assertResponse(res, 200);
  expect(body.comparison).toEqual({ status: 'unavailable', reason });
}

describe('pool comparison evidence and budgets', () => {
  it('uses the same trade/reference/gap as Phase 1 and makes at most six bounded calls', async () => {
    const { app, provider, log, compare } = setup();
    provider.walletTrades.mockResolvedValueOnce({ data: [], meta: { next_cursor: 'second-page' } });
    const synthetic = createSyntheticProvider();
    const wallet = await synthetic.walletTrades(wallets.active, undefined, new AbortController().signal) as { data: unknown[] };
    provider.walletTrades.mockResolvedValueOnce({ ...wallet, meta: { next_cursor: 'not-read' } });
    provider.tokenPools.mockResolvedValueOnce(peers(actual, first, first, second, third));
    const firstRead = deferred<unknown>(), secondRead = deferred<unknown>(), bothStarted = deferred<void>();
    let peerReads = 0;
    const original = provider.poolOhlcv.getMockImplementation()!;
    provider.poolOhlcv.mockImplementation((address, timestamp, signal, token) => {
      if (address === actual) return original(address, timestamp, signal, token);
      if (++peerReads === 2) bothStarted.resolve();
      return address === first ? firstRead.promise : secondRead.promise;
    });
    const pending = compare();
    const firstEvent = await Promise.race([bothStarted.promise.then(() => 'both peers started'), pending.then(() => 'request ended')]);
    firstRead.resolve(candle(9.8));
    secondRead.resolve(candle(10.2));
    expect(firstEvent).toBe('both peers started');
    const body = await assertResponse(await pending, 200);
    expect(provider.walletTrades.mock.calls.map(([address, cursor]) => [address, cursor])).toEqual([[wallets.active, undefined], [wallets.active, 'second-page']]);
    expect(provider.tokenPools).toHaveBeenCalledExactlyOnceWith(base, expect.any(AbortSignal));
    expect(provider.poolOhlcv.mock.calls.map(([address, timestamp, , token]) => [address, timestamp, token])).toEqual([
      [actual, minute + 95, undefined], [first, minute + 59, base], [second, minute + 59, base],
    ]);
    expect(log).toHaveBeenLastCalledWith(expect.objectContaining({ route: 'pool-comparison', upstreamCalls: 6, analysisOutcome: 'available' }));
    const phase1 = await (await app.fetch(request('/api/v1/trade-analysis'))).json() as { trade: unknown; analysis: Record<string, unknown> };
    expect(body.trade).toEqual(phase1.trade);
    expect(body.comparison).toMatchObject({ status: 'available', direction: phase1.analysis.direction,
      methodology: 'same_pair_prior_close_v1', baseMint: base, quoteMint: quote, referenceAt: phase1.analysis.referenceAt,
      executedPrice: phase1.analysis.executedPrice, actualPool: { poolAddress: actual, close: phase1.analysis.referencePrice },
      peerPool: { poolAddress: first, close: '9.8' }, gapVsActualBps: phase1.analysis.gapBps,
    });
  });

  it('keeps provider order when second peer finishes first', async () => {
    const { provider, compare } = setup();
    provider.tokenPools.mockResolvedValueOnce(peers(first, second));
    const firstRead = deferred<unknown>();
    const secondResolved = deferred<void>();
    provider.poolOhlcv.mockImplementationOnce(async () => candle(10));
    provider.poolOhlcv.mockImplementationOnce(() => firstRead.promise);
    provider.poolOhlcv.mockImplementationOnce(async () => {
      secondResolved.resolve();
      return candle(10.2);
    });
    const pending = compare();
    expect(await Promise.race([secondResolved.promise.then(() => 'second'), pending.then(() => 'ended')])).toBe('second');
    firstRead.resolve(candle(9.8));
    expect((await assertAvailable(await pending)).peerPool.poolAddress).toBe(first);
  });

  it('skips discovery below 3 seconds remaining but permits it at the boundary', async () => {
    for (const elapsed of [7_001, 7_000]) {
      const { provider, advance, compare } = setup();
      provider.poolOhlcv.mockImplementationOnce(async () => { advance(elapsed); return candle(10); });
      provider.tokenPools.mockResolvedValueOnce(peers());
      await assertUnavailable(await compare(), elapsed === 7_001 ? 'PEER_DATA_UNAVAILABLE' : 'NO_PEER_POOL');
      expect(provider.tokenPools).toHaveBeenCalledTimes(elapsed === 7_001 ? 0 : 1);
    }
  });

  it('returns 504 at the 10-second deadline before primary is known, or peer unavailable after', async () => {
    vi.useFakeTimers();
    try {
      for (const afterPrimary of [false, true]) {
        const { provider, compare } = setup();
        const started = deferred<AbortSignal>();
        if (afterPrimary) provider.tokenPools.mockImplementationOnce((_, signal) => { started.resolve(signal); return new Promise(() => {}); });
        else provider.poolOhlcv.mockImplementationOnce((_, __, signal) => { started.resolve(signal); return new Promise(() => {}); });
        let settled = false;
        const pending = compare().finally(() => { settled = true; });
        const signal = await Promise.race([started.promise, pending.then(() => { throw new Error('Request ended before upstream started'); })]);
        await vi.advanceTimersByTimeAsync(9_999);
        expect(signal.aborted).toBe(false);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(signal.aborted).toBe(true);
        if (afterPrimary) await assertUnavailable(await pending, 'PEER_DATA_UNAVAILABLE');
        else await assertError(await pending, 504, 'UPSTREAM_TIMEOUT');
      }
    } finally { vi.useRealTimers(); }
  });
});

describe('pool comparison unavailability and errors', () => {
  it('rejects disabled route before method, body, quota or upstream', async () => {
    const { app, limit, assertNoUpstream } = setup({ enabled: false });
    await assertError(await app.fetch(new Request(`https://worker.example${path}`)), 404, 'NOT_FOUND');
    const invalid = new Request(`https://worker.example${path}`, { method: 'POST', body: 'x'.repeat(2_049) });
    await assertError(await app.fetch(invalid), 404, 'NOT_FOUND');
    expect(invalid.bodyUsed).toBe(false);
    expect(limit).not.toHaveBeenCalled();
    assertNoUpstream();
  });

  it('rejects incorrect method, non-JSON, malformed, oversized, and extra or invalid input', async () => {
    const { app, limit, assertNoUpstream } = setup();
    const url = `https://worker.example${path}`;
    expect((await assertError(await app.fetch(new Request(url)), 405, 'METHOD_NOT_ALLOWED')).headers.get('allow')).toBe('POST');
    const raw = (body: string, type = 'application/json') => app.fetch(new Request(url, { method: 'POST', headers: { 'Content-Type': type }, body }));
    await assertError(await raw(JSON.stringify(input), 'text/plain'), 400, 'INVALID_REQUEST');
    await assertError(await raw('{'), 400, 'INVALID_REQUEST');
    await assertError(await raw(' '.repeat(2_049)), 413, 'TOO_LARGE');
    for (const body of [{ ...input, poolAddress: actual }, { ...input, beforeTimestamp: minute }, { ...input, walletAddress: 'bad' }, { ...input, tradeId: '' }]) {
      await assertError(await app.fetch(request(path, body)), 400, 'INVALID_REQUEST');
    }
    expect(limit).not.toHaveBeenCalled();
    assertNoUpstream();
  });

  it('retains unknown-row, live-off and wallet upstream mappings', async () => {
    const { provider, compare } = setup();
    await assertError(await compare('does-not-exist'), 404, 'TRADE_NOT_FOUND');
    await assertError(await compare(ids.buyWorse, wallets.timeout), 504, 'UPSTREAM_TIMEOUT');
    await assertError(await compare(ids.buyWorse, wallets.malformed), 502, 'UPSTREAM_SCHEMA');
    expect((await assertError(await compare(ids.buyWorse, wallets.throttled), 503, 'UPSTREAM_THROTTLED')).headers.get('retry-after')).toBe('21');
    await assertError(await compare(ids.buyWorse, wallets.auth), 503, 'SERVICE_UNAVAILABLE');
    expect(provider.poolOhlcv).not.toHaveBeenCalled();
    expect(provider.tokenPools).not.toHaveBeenCalled();
    const liveOff = setup({ liveEnabled: false });
    await assertError(await liveOff.compare(), 503, 'SERVICE_UNAVAILABLE');
    liveOff.assertNoUpstream();
  });

  it('does not discover peers when primary is not available', async () => {
    const { provider, compare } = setup();
    await assertUnavailable(await compare(ids.noPool), 'PRIMARY_UNAVAILABLE');
    expect(provider.poolOhlcv).not.toHaveBeenCalled();
    await assertUnavailable(await compare(ids.noRecentCandle), 'PRIMARY_UNAVAILABLE');
    provider.poolOhlcv.mockRejectedValueOnce(new UpstreamTimeoutError());
    await assertUnavailable(await compare(), 'PRIMARY_UNAVAILABLE');
    expect(provider.tokenPools).not.toHaveBeenCalled();
    const unverified = setup({ orientationVerified: false });
    await assertUnavailable(await unverified.compare(), 'PRIMARY_UNAVAILABLE');
    expect(unverified.provider.poolOhlcv).not.toHaveBeenCalled();
    expect(unverified.provider.tokenPools).not.toHaveBeenCalled();
  });

  it('distinguishes valid absent or misaligned data from malformed envelopes', async () => {
    const { provider, compare } = setup();
    provider.tokenPools.mockResolvedValueOnce(peers(actual));
    await assertUnavailable(await compare(), 'NO_PEER_POOL');
    provider.tokenPools.mockResolvedValueOnce({ data: null });
    await assertUnavailable(await compare(), 'PEER_DATA_UNAVAILABLE');
    provider.tokenPools.mockResolvedValueOnce(peers(first));
    provider.poolOhlcv.mockResolvedValueOnce(candle(10)).mockResolvedValueOnce(candle(10, minute - 60));
    await assertUnavailable(await compare(), 'NO_ALIGNED_PEER_CANDLE');
    provider.tokenPools.mockResolvedValueOnce(peers(first));
    provider.poolOhlcv.mockResolvedValueOnce(candle(10)).mockResolvedValueOnce({ data: { attributes: { ohlcv_list: null } } });
    await assertUnavailable(await compare(), 'PEER_DATA_UNAVAILABLE');
  });

  it('does not retry discovery failures', async () => {
    const { provider, compare } = setup();
    provider.tokenPools.mockRejectedValueOnce(new UpstreamThrottledError(10));
    await assertUnavailable(await compare(), 'PEER_DATA_UNAVAILABLE');
    expect(provider.tokenPools).toHaveBeenCalledTimes(1);
    expect(provider.poolOhlcv).toHaveBeenCalledTimes(1);
  });

  it('reports failed or skipped reads over valid misalignment without a qualified peer', async () => {
    for (const skip of [false, true]) {
      const { provider, advance, compare } = setup();
      provider.tokenPools.mockResolvedValueOnce(peers(first, second));
      provider.poolOhlcv.mockResolvedValueOnce(candle(10)).mockImplementationOnce(async () => {
        if (skip) { advance(7_001); return candle(9.8, minute - 60); }
        throw new UpstreamUnavailableError();
      }).mockResolvedValueOnce(candle(10, minute - 60));
      await assertUnavailable(await compare(), 'PEER_DATA_UNAVAILABLE');
      expect(provider.tokenPools).toHaveBeenCalledTimes(1);
      expect(provider.poolOhlcv).toHaveBeenCalledTimes(skip ? 2 : 3);
    }
  });

  it('returns a qualifying second peer even when the first read fails', async () => {
    const { provider, compare } = setup();
    provider.tokenPools.mockResolvedValueOnce(peers(first, second));
    provider.poolOhlcv.mockResolvedValueOnce(candle(10)).mockRejectedValueOnce(new UpstreamThrottledError()).mockResolvedValueOnce(candle(9.8));
    expect((await assertAvailable(await compare())).peerPool.poolAddress).toBe(second);
    expect(provider.poolOhlcv).toHaveBeenCalledTimes(3);
  });

  it.each([1e-78, 1e-79])('does not replace a first aligned peer with close %s when Decimal bounds fail', async (close) => {
    const { provider, compare } = setup();
    provider.tokenPools.mockResolvedValueOnce(peers(first, second));
    // 1e-78 produces an unrepresentable gap; 1e-79 is itself too long when formatted.
    provider.poolOhlcv.mockResolvedValueOnce(candle(10)).mockResolvedValueOnce(candle(close)).mockResolvedValueOnce(candle(9.8));
    await assertUnavailable(await compare(), 'PEER_DATA_UNAVAILABLE');
    expect(provider.poolOhlcv).toHaveBeenCalledTimes(3);
  });

  it('returns service unavailable on primary, discovery or peer authorization failure', async () => {
    for (const stage of ['primary', 'discovery', 'peer'] as const) {
      const { provider, compare } = setup();
      const auth = new UpstreamAuthError();
      if (stage === 'primary') provider.poolOhlcv.mockRejectedValueOnce(auth);
      if (stage === 'discovery') provider.tokenPools.mockRejectedValueOnce(auth);
      if (stage === 'peer') {
        provider.tokenPools.mockResolvedValueOnce(peers(first, second));
        provider.poolOhlcv.mockResolvedValueOnce(candle(10)).mockRejectedValueOnce(auth).mockResolvedValueOnce(candle(9.8));
      }
      await assertError(await compare(), 503, 'SERVICE_UNAVAILABLE');
    }
  });
});


describe('synthetic comparison scenarios', () => {
  it('qualifies a reversed discovery pool using the requested base mint', async () => {
    const { compare, provider } = setup();
    const comparison = await assertAvailable(await compare(comparisonIds.reversed, wallets.comparison));
    expect(comparison.peerPool).toEqual({ poolAddress: key(91), dex: 'Synthetic Peer DEX', close: '9.7' });
    expect(provider.poolOhlcv).toHaveBeenLastCalledWith(key(91), minute + 59, expect.any(AbortSignal), key(70));
  });

  it.each([
    [comparisonIds.noPeer, 'NO_PEER_POOL'],
    [comparisonIds.noAligned, 'NO_ALIGNED_PEER_CANDLE'],
    [comparisonIds.throttled, 'PEER_DATA_UNAVAILABLE'],
    [comparisonIds.primaryUnavailable, 'PRIMARY_UNAVAILABLE'],
  ])('serves %s as %s', async (tradeId, reason) => {
    const { compare } = setup();
    await assertUnavailable(await compare(tradeId, wallets.comparison), reason);
  });

  it('uses the qualifying second fixture peer when first provider call fails', async () => {
    const { compare } = setup();
    expect((await assertAvailable(await compare(comparisonIds.secondQualifies, wallets.comparison))).peerPool.close).toBe('9.6');
  });
});

describe('pool comparison v2 (comparisonVersion: 2)', () => {
  it('keeps v1 schema and v1 provider-order selection unchanged when comparisonVersion is omitted or 1', async () => {
    for (const extra of [{}, { comparisonVersion: 1 }]) {
      const { app, provider } = setup();
      provider.tokenPools.mockResolvedValueOnce(peers(first, second, third));
      provider.poolOhlcv
        .mockResolvedValueOnce(candle(10))
        .mockResolvedValueOnce(candle(9.9))
        .mockResolvedValueOnce(candle(9.5))
        .mockResolvedValueOnce(candle(9.1));
      const res = await assertResponse(await app.fetch(request(path, { walletAddress: wallets.active, tradeId: ids.buyWorse, ...extra })), 200);
      expect(res.comparison).toMatchObject({
        status: 'available',
        methodology: 'same_pair_prior_close_v1',
        peerPool: { poolAddress: first, close: '9.9' },
      });
      // v1 considers only 2 peers (1 primary + 2 peers = 3 ohlcv)
      expect(provider.poolOhlcv).toHaveBeenCalledTimes(3);
    }
  });

  it('rejects invalid comparisonVersion: 3 with INVALID_REQUEST before quota or upstream', async () => {
    const { app, limit, assertNoUpstream } = setup();
    await assertError(
      await app.fetch(request(path, { walletAddress: wallets.active, tradeId: ids.buyWorse, comparisonVersion: 3 })),
      400,
      'INVALID_REQUEST',
    );
    expect(limit).not.toHaveBeenCalled();
    assertNoUpstream();
  });

  it('caps v2 at 7 upstream calls with max 2 concurrent OHLCV and selects best of 3 alternatives', async () => {
    const { app, provider, log } = setup();
    const synthetic = createSyntheticProvider();
    const wallet = await synthetic.walletTrades(wallets.active, undefined, new AbortController().signal) as { data: unknown[] };
    provider.walletTrades.mockResolvedValueOnce({ data: [], meta: { next_cursor: 'p2' } }).mockResolvedValueOnce(wallet);
    provider.tokenPools.mockResolvedValueOnce(peers(first, second, third, key(64)));

    let inFlight = 0;
    let peakInFlight = 0;
    const original = provider.poolOhlcv.getMockImplementation()!;
    provider.poolOhlcv.mockImplementation(async (address, timestamp, signal, token) => {
      if (address === actual) return original(address, timestamp, signal, token);
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await Promise.resolve();
      try {
        if (address === first) return candle(10.1);
        if (address === second) return candle(9.5);
        return candle(9.8);
      } finally {
        inFlight -= 1;
      }
    });

    const body = await assertResponse(
      await app.fetch(request(path, { walletAddress: wallets.active, tradeId: ids.buyWorse, comparisonVersion: 2 })),
      200,
    );
    expect(peakInFlight).toBeLessThanOrEqual(2);
    expect(body.comparison).toMatchObject({
      status: 'available',
      methodology: 'same_pair_prior_close_v2',
      peerPool: { poolAddress: second, close: '9.5' },
      candidatesConsidered: 3,
      candidatesQualified: 3,
      alternativesFailed: 0,
      alternativeOutcome: 'best',
      alternativesTiedAtBest: 1,
      actualVsAlternative: 'less_favorable',
    });
    expect(log).toHaveBeenLastCalledWith(expect.objectContaining({ upstreamCalls: 7, analysisOutcome: 'available' }));
  });

  it('emits AvailablePoolComparisonV2 with alternativesFailed when 1 qualifies and 1 fails', async () => {
    const { app, provider } = setup();
    provider.tokenPools.mockResolvedValueOnce(peers(first, second));
    provider.poolOhlcv
      .mockResolvedValueOnce(candle(10))
      .mockRejectedValueOnce(new UpstreamUnavailableError())
      .mockResolvedValueOnce(candle(9.8));
    const body = await assertResponse(
      await app.fetch(request(path, { walletAddress: wallets.active, tradeId: ids.buyWorse, comparisonVersion: 2 })),
      200,
    );
    expect(body.comparison).toMatchObject({
      status: 'available',
      methodology: 'same_pair_prior_close_v2',
      peerPool: { poolAddress: second, close: '9.8' },
      candidatesConsidered: 2,
      candidatesQualified: 1,
      alternativesFailed: 1,
      alternativeOutcome: 'only',
      alternativesTiedAtBest: 1,
      actualVsAlternative: 'less_favorable',
    });
  });

  it('distinguishes NO_ALIGNED_PEER_CANDLE from PEER_DATA_UNAVAILABLE in v2', async () => {
    const { app, provider } = setup();
    provider.tokenPools.mockResolvedValueOnce(peers(first, second));
    provider.poolOhlcv
      .mockResolvedValueOnce(candle(10))
      .mockResolvedValueOnce(candle(10, minute - 60))
      .mockResolvedValueOnce(candle(10, minute - 60));
    const missing = await assertResponse(
      await app.fetch(request(path, { walletAddress: wallets.active, tradeId: ids.buyWorse, comparisonVersion: 2 })),
      200,
    );
    expect(missing.comparison).toEqual({ status: 'unavailable', reason: 'NO_ALIGNED_PEER_CANDLE' });

    provider.tokenPools.mockResolvedValueOnce(peers(first, second));
    provider.poolOhlcv
      .mockResolvedValueOnce(candle(10))
      .mockRejectedValueOnce(new UpstreamUnavailableError())
      .mockResolvedValueOnce(candle(10, minute - 60));
    const failed = await assertResponse(
      await app.fetch(request(path, { walletAddress: wallets.active, tradeId: ids.buyWorse, comparisonVersion: 2 })),
      200,
    );
    expect(failed.comparison).toEqual({ status: 'unavailable', reason: 'PEER_DATA_UNAVAILABLE' });
  });

  it('classifies missing or mismatched alternative meta as failed in v2 while leaving v1 unchanged', async () => {
    const { app, provider } = setup();
    const missingMeta = { data: { attributes: { ohlcv_list: [[minute, 9.8, 9.8, 9.8, 9.8, 10]] } } };
    const swappedMeta = {
      data: { attributes: { ohlcv_list: [[minute, 9.8, 9.8, 9.8, 9.8, 10]] } },
      meta: { base: { address: quote }, quote: { address: base } },
    };

    // v2: all peers missing/mismatched meta -> PEER_DATA_UNAVAILABLE (never NO_ALIGNED_PEER_CANDLE)
    provider.tokenPools.mockResolvedValueOnce(peers(first, second));
    provider.poolOhlcv
      .mockResolvedValueOnce(candle(10))
      .mockResolvedValueOnce(missingMeta)
      .mockResolvedValueOnce(swappedMeta);
    const unavailable = await assertResponse(
      await app.fetch(request(path, { walletAddress: wallets.active, tradeId: ids.buyWorse, comparisonVersion: 2 })),
      200,
    );
    expect(unavailable.comparison).toEqual({ status: 'unavailable', reason: 'PEER_DATA_UNAVAILABLE' });

    // v2: 1 missing meta + 1 qualified -> available with alternativesFailed: 1
    provider.tokenPools.mockResolvedValueOnce(peers(first, second));
    provider.poolOhlcv
      .mockResolvedValueOnce(candle(10))
      .mockResolvedValueOnce(missingMeta)
      .mockResolvedValueOnce(candle(9.7));
    const available = await assertResponse(
      await app.fetch(request(path, { walletAddress: wallets.active, tradeId: ids.buyWorse, comparisonVersion: 2 })),
      200,
    );
    expect(available.comparison).toMatchObject({
      status: 'available',
      alternativesFailed: 1,
      alternativeOutcome: 'only',
      peerPool: { poolAddress: second, close: '9.7' },
    });

    // v1 unchanged: missing/mismatched meta treated as not_aligned -> NO_ALIGNED_PEER_CANDLE
    provider.tokenPools.mockResolvedValueOnce(peers(first));
    provider.poolOhlcv
      .mockResolvedValueOnce(candle(10))
      .mockResolvedValueOnce(missingMeta);
    const v1 = await assertResponse(
      await app.fetch(request(path, { walletAddress: wallets.active, tradeId: ids.buyWorse })),
      200,
    );
    expect(v1.comparison).toEqual({ status: 'unavailable', reason: 'NO_ALIGNED_PEER_CANDLE' });
  });
});

import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { analyzePoolTrade, comparePairPools, comparePools, getHealth, listWalletTrades } from '../src/lib/api/client';
import { ApiError, parseRetryAfter } from '../src/lib/api/errors';
import type { operations } from '../src/lib/api/schema';
import { row } from './review-fixtures';

const request = { walletAddress: '11111111111111111111111111111111' };
const comparisonRequest = { ...request, tradeId: 'opaque/id' };
const baseMint = 'So11111111111111111111111111111111111111112';
const quoteMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const comparisonTrade = {
  ...row(comparisonRequest.tradeId), signature: '1'.repeat(64),
  tokenIn: { mint: quoteMint, amount: '1' }, tokenOut: { mint: baseMint, amount: '1' },
};
const availableComparison = {
  status: 'available', methodology: 'same_pair_prior_close_v2', direction: 'buy_base',
  baseMint, quoteMint, referenceAt: '2026-01-01T00:00:00.000Z', executedPrice: '1.01',
  actualPool: { poolAddress: request.walletAddress, dex: null, close: '1' },
  peerPool: { poolAddress: baseMint, dex: 'DEX', close: '1.02' },
  gapVsActualBps: '100', gapVsPeerBps: '-98.0392156862745', poolCloseDiffBps: '-196.078431372549',
  candidatesConsidered: 2, candidatesQualified: 2, alternativesFailed: 0,
  alternativeOutcome: 'best', alternativesTiedAtBest: 1, actualVsAlternative: 'more_favorable',
} as const;
const availableResponse = { trade: comparisonTrade, comparison: availableComparison };
const pairRequest = { sellMint: baseMint, buyMint: quoteMint, windowMinutes: 15 as const };
const pairAvailableResponse = {
  status: 'available' as const,
  methodology: 'pair_minute_lead_v1' as const,
  sellMint: baseMint,
  buyMint: quoteMint,
  priceUnit: 'buy_per_sell' as const,
  windowStart: '2026-01-01T00:00:00.000Z',
  windowEnd: '2026-01-01T00:15:00.000Z',
  requestedMinutes: 15 as const,
  commonMinutes: 10,
  tieMinutes: 1,
  minimumCommonMinutes: 8 as const,
  poolsChecked: 2,
  poolsCompared: 2,
  poolsFailed: 0,
  ranked: true,
  insufficientReason: null,
  notCompared: [],
  discovery: { sides: [{ side: 'sell', status: 'success', rowsSearched: 3 }], uniqueMatches: 2 },
  latestSharedMinute: null,
  singlePoolClose: null,
  pools: [
    { poolAddress: request.walletAddress, dex: 'Orca', selectionOrder: 1, status: 'compared' as const, failureReason: null, minutesWithData: 12, minutesLed: 6, rank: 1 },
    { poolAddress: baseMint, dex: 'Raydium', selectionOrder: 2, status: 'compared' as const, failureReason: null, minutesWithData: 10, minutesLed: 3, rank: 2 },
  ],
};
const upstreamTimeout = {
  error: { code: 'UPSTREAM_TIMEOUT', message: 'Trade lookup timed out.', requestId: 'req-504' },
};

function responseOnAbort(signal: AbortSignal): Promise<Response> {
  return new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('browser API client', () => {
  it('sends JSON wallet and analysis requests to relative same-origin endpoints', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({}));
    vi.stubGlobal('fetch', fetch);
    const analysisRequest = { ...request, tradeId: 'opaque/id' };

    await listWalletTrades(request);
    await analyzePoolTrade(analysisRequest);

    expect(fetch).toHaveBeenNthCalledWith(1, '/api/v1/wallet-trades', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(request),
    }));
    expect(fetch).toHaveBeenNthCalledWith(2, '/api/v1/trade-analysis', expect.objectContaining({
      method: 'POST', body: JSON.stringify(analysisRequest),
    }));
  });

  it('sends wallet, trade ID and comparisonVersion: 2 in a relative same-origin comparison POST', async () => {
    expectTypeOf(comparePools).parameter(0).toMatchTypeOf<
      operations['comparePools']['requestBody']['content']['application/json']
    >();
    const result = {
      trade: comparisonTrade,
      comparison: { status: 'unavailable', reason: 'NO_PEER_POOL' },
    } satisfies operations['comparePools']['responses'][200]['content']['application/json'];
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(result));
    vi.stubGlobal('fetch', fetch);
    const requestWithExtraField = { ...comparisonRequest, poolAddress: 'not-sent' };

    await expect(comparePools(requestWithExtraField)).resolves.toEqual(result);
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/v1/pool-comparison', expect.objectContaining({
      method: 'POST', mode: 'same-origin', redirect: 'error',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...comparisonRequest, comparisonVersion: 2 }),
    }));
  });

  it('sends pair-pool-comparison POST to relative same-origin endpoint and validates DTO', async () => {
    expectTypeOf(comparePairPools).parameter(0).toEqualTypeOf<
      operations['comparePairPools']['requestBody']['content']['application/json']
    >();
    expectTypeOf(comparePairPools).returns.resolves.toEqualTypeOf<
      operations['comparePairPools']['responses'][200]['content']['application/json']
    >();
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(pairAvailableResponse));
    vi.stubGlobal('fetch', fetch);

    await expect(comparePairPools(pairRequest)).resolves.toEqual(pairAvailableResponse);
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/v1/pair-pool-comparison', expect.objectContaining({
      method: 'POST', mode: 'same-origin', redirect: 'error',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(pairRequest),
    }));

    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ ...pairAvailableResponse, sellMint: quoteMint })));
    await expect(comparePairPools(pairRequest)).rejects.toMatchObject({ code: 'INVALID_RESPONSE', status: 200 });
  });

  it.each([
    'NO_RECENT_SWAPS', 'NEAR_PARITY', 'SWAPS_DISAGREE', 'SWAP_PAIR_MISMATCH',
    'RUNTIME_SELECTION_CAP', 'CHECK_SKIPPED', 'CHECK_UNAVAILABLE',
  ])('accepts runtime reason %s and preserves direction sources', async (reason) => {
    const reply = {
      ...pairAvailableResponse,
      pools: pairAvailableResponse.pools.map((pool, index) => ({ ...pool, directionSource: index ? 'recent_swaps' : 'recorded' })),
      notCompared: [{ poolAddress: quoteMint, dex: 'Unranked', reason }],
    };
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json(reply)));
    await expect(comparePairPools(pairRequest)).resolves.toEqual(reply);
  });

  it('rejects unknown direction sources', async () => {
    const reply = {
      ...pairAvailableResponse,
      pools: pairAvailableResponse.pools.map((pool) => ({ ...pool, directionSource: 'unknown' })),
    };
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json(reply)));
    await expect(comparePairPools(pairRequest)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('preserves a valid available comparison reply', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json(availableResponse)));
    await expect(comparePools(comparisonRequest)).resolves.toEqual(availableResponse);
  });

  it.each([
    ['empty object', {}], ['null body', null],
    ['missing trade fields', { ...availableResponse, trade: { id: comparisonRequest.tradeId } }],
    ['wrong trade ID', { ...availableResponse, trade: { ...comparisonTrade, id: 'some-other-row' } }],
    ['incomplete available', { ...availableResponse, comparison: { status: 'available' } }],
    ['unknown reason', { ...availableResponse, comparison: { status: 'unavailable', reason: 'BAD' } }],
    ['invalid timestamp', { ...availableResponse, comparison: { ...availableComparison, referenceAt: 'invalid timestamp' } }],
    ['invalid mint', { ...availableResponse, comparison: { ...availableComparison, quoteMint: null } }],
    ['invalid peer close', { ...availableResponse, comparison: {
      ...availableComparison, peerPool: { ...availableComparison.peerPool, close: 'not a decimal' },
    } }],
    ['unsafe exponent', { ...availableResponse, comparison: { ...availableComparison, gapVsPeerBps: '1e1000000000' } }],
  ] as const)('maps a 200 comparison with %s to INVALID_RESPONSE', async (_, body) => {
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json(body)));
    await expect(comparePools(comparisonRequest)).rejects.toMatchObject({ code: 'INVALID_RESPONSE', status: 200 });
  });

  it.each([
    { status: 'ok' },
    { status: 'ok', features: { poolComparison: true } },
  ] as const)('reads health via GET and preserves optional features: %j', async (health) => {
    expectTypeOf(getHealth).returns.resolves.toEqualTypeOf<
      operations['getHealth']['responses'][200]['content']['application/json']
    >();
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(health));
    vi.stubGlobal('fetch', fetch);

    await expect(getHealth()).resolves.toEqual(health);
    expect(fetch).toHaveBeenCalledWith('/api/v1/health', expect.objectContaining({ method: 'GET' }));
  });

  it.each([
    ['wallet', () => listWalletTrades(request)],
    ['analysis', () => analyzePoolTrade(comparisonRequest)],
    ['health', () => getHealth()],
  ] as const)('aborts a stalled %s request at ten seconds, not before', async (_, send) => {
    vi.useFakeTimers();
    const fetch = vi.fn<typeof globalThis.fetch>((_, init) => responseOnAbort(init!.signal!));
    vi.stubGlobal('fetch', fetch);
    const failure = expect(send()).rejects.toMatchObject({ name: 'ApiError', code: 'CLIENT_TIMEOUT' });
    const signal = fetch.mock.calls[0]![1]!.signal!;

    await vi.advanceTimersByTimeAsync(9_999);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal.aborted).toBe(true);
    await failure;
  });

  it('aborts a stalled comparison request at twelve seconds, not before', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<typeof globalThis.fetch>((_, init) => responseOnAbort(init!.signal!));
    vi.stubGlobal('fetch', fetch);
    const failure = expect(comparePools(comparisonRequest)).rejects.toMatchObject({ code: 'CLIENT_TIMEOUT' });
    const signal = fetch.mock.calls[0]![1]!.signal!;

    await vi.advanceTimersByTimeAsync(11_999);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal.aborted).toBe(true);
    await failure;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('propagates the comparison caller’s cancellation reason and clears the safety timer', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<typeof globalThis.fetch>((_, init) => responseOnAbort(init!.signal!));
    vi.stubGlobal('fetch', fetch);
    const controller = new AbortController();
    const reason = new Error('stale selection');
    const failure = expect(comparePools(comparisonRequest, controller.signal)).rejects.toBe(reason);

    controller.abort(reason);
    expect(fetch.mock.calls[0]![1]!.signal!.reason).toBe(reason);
    await failure;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('surfaces the server 504 at eight seconds as UPSTREAM_TIMEOUT', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => {
      setTimeout(() => resolve(Response.json(upstreamTimeout, { status: 504 })), 8_000);
    }));
    const failure = expect(listWalletTrades(request)).rejects.toMatchObject({
      name: 'ApiError', status: 504, ...upstreamTimeout.error,
    });

    await vi.advanceTimersByTimeAsync(8_000);
    await failure;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('includes response-body reads in the ten-second deadline', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', (_: RequestInfo, init: RequestInit) => Promise.resolve(new Response(new ReadableStream({
      start(stream) {
        init.signal!.addEventListener('abort', () => stream.error(init.signal!.reason), { once: true });
      },
    }))));
    const failure = expect(listWalletTrades(request)).rejects.toMatchObject({ code: 'CLIENT_TIMEOUT' });

    await vi.advanceTimersByTimeAsync(10_000);
    await failure;
  });

  it('propagates caller cancellation and clears the safety timer', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<typeof globalThis.fetch>((_, init) => responseOnAbort(init!.signal!));
    vi.stubGlobal('fetch', fetch);
    const controller = new AbortController();
    const pending = listWalletTrades(request, controller.signal);
    const failure = expect(pending).rejects.toMatchObject({ name: 'AbortError' });

    controller.abort();
    expect(fetch.mock.calls[0]![1]!.signal!.aborted).toBe(true);
    await failure;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not start fetch when the caller signal is already aborted', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal('fetch', fetch);
    const reason = new Error('stale selection');

    await expect(listWalletTrades(request, AbortSignal.abort(reason))).rejects.toBe(reason);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['wallet', () => listWalletTrades(request)],
    ['comparison', () => comparePools(comparisonRequest)],
  ] as const)('preserves the typed %s rate-limit envelope and retry delay', async (_, send) => {
    const error = { code: 'RATE_LIMITED', message: 'Attempt limit reached.', requestId: 'req-429' };
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ error }, {
      status: 429, headers: { 'Retry-After': '30' },
    })));
    const result = await send().catch((failure: unknown) => failure);
    expect(result).toBeInstanceOf(ApiError);
    expect(result).toMatchObject({ status: 429, retryAfterSeconds: 30, ...error });
  });

  it('does not surface arbitrary server error bodies', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({
      error: { code: 'UNKNOWN', message: 'sensitive upstream text', requestId: 'req-001' },
    }, { status: 502 })));

    await expect(listWalletTrades(request)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE', status: 502, message: 'The service returned an unexpected response.',
    });
  });

  it('handles non-JSON replies without exposing parser output', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('<html>Sensitive data</html>')));

    await expect(getHealth()).rejects.toMatchObject({ code: 'INVALID_RESPONSE', status: 200 });
  });

  it('converts fetch failures into safe network errors', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('sensitive connection details')));

    await expect(listWalletTrades(request)).rejects.toMatchObject({
      code: 'NETWORK_ERROR', message: 'Could not reach the service. Please try again.',
    });
  });
});

describe('Retry-After parsing', () => {
  it('accepts positive integer seconds as defined by the API contract', () => {
    expect(parseRetryAfter('  030  ')).toBe(30);
  });

  it.each([null, '', '0', '-10', '1.5', '15s', '10, 20', '1e2', '9007199254740992', 'Wed, 03 Dec 2026 00:00:00 GMT'])(
    'rejects unsupported or unsafe Retry-After value %s',
    (value) => expect(parseRetryAfter(value)).toBeUndefined(),
  );
});

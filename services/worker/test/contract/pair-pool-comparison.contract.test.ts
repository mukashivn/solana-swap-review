import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import bs58 from 'bs58';
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import type { operations } from '../../../../apps/web/src/lib/api/schema';
import { createApp, PAIR_POOL_COMPARISON_PATH } from '../../src/app';
import { PAIR_ORIENTATION_MODES, type OrientationRegistry } from '../../src/domain/pairComparison';
import {
  UpstreamAuthError,
  UpstreamThrottledError,
  UpstreamTimeoutError,
  UpstreamUnavailableError,
  type PoolComparisonProvider,
} from '../../src/providers/types';
import { createPairPoolComparisonHandler } from '../../src/routes/pairPoolComparison';
import { METEORA_UNVERIFIED, solUsdcMeteoraAheadPage } from '../fixtures/feature005';

type PairResponse = operations['comparePairPools']['responses'][200]['content']['application/json'];

const openapi = parse(readFileSync(new URL('../../../../docs/openapi.yaml', import.meta.url), 'utf8'));
const ajv = addFormats(new Ajv2020({ strict: false }));
const operation = openapi.paths['/pair-pool-comparison'].post;
const responseValidator = (status: number) => {
  const response = operation.responses[status] ?? operation.responses.default;
  const contract = response.$ref ? openapi.components.responses[response.$ref.split('/').at(-1)] : response;
  return ajv.compile({ components: openapi.components, ...contract.content['application/json'].schema });
};

const WSOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const ORCA = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
const RAY_CLMM = '3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv';
const RAY_AMM = '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2';
const key = (seed: number) => bs58.encode(new Uint8Array(32).fill(seed));
const NOW_MS = Date.parse('2026-12-05T09:28:17.000Z'); // endSec = 1796462880

const request = (body: unknown, ip = '192.0.2.10') =>
  new Request(`https://worker.example${PAIR_POOL_COMPARISON_PATH}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
    body: JSON.stringify(body),
  });

async function assertResponse(res: Response, status: 200): Promise<PairResponse>;
async function assertResponse(res: Response, status: number): Promise<unknown>;
async function assertResponse(res: Response, status: number) {
  expect(operation.operationId).toBe('comparePairPools');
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
  const body = await assertResponse(res, status);
  expect(body).toMatchObject({ error: { code } });
  return res;
}

function discoveryPayload(
  pools: readonly { pool: string; base?: string; quote?: string; dexId?: string; dexName?: string }[],
) {
  const tokens = new Map<string, string>();
  const dexes = new Map<string, string>();
  const data = pools.map((entry, idx) => {
    const baseMint = entry.base ?? WSOL;
    const quoteMint = entry.quote ?? USDC;
    const baseId = `t_${baseMint}`;
    const quoteId = `t_${quoteMint}`;
    tokens.set(baseId, baseMint);
    tokens.set(quoteId, quoteMint);
    const dexId = entry.dexId ?? `d_${idx}`;
    dexes.set(dexId, entry.dexName ?? 'Orca');
    return {
      type: 'pool',
      attributes: { address: entry.pool },
      relationships: {
        base_token: { data: { type: 'token', id: baseId } },
        quote_token: { data: { type: 'token', id: quoteId } },
        dex: { data: { type: 'dex', id: dexId } },
      },
    };
  });
  return {
    data,
    included: [
      ...[...tokens.entries()].map(([id, address]) => ({ type: 'token', id, attributes: { address } })),
      ...[...dexes.entries()].map(([id, name]) => ({ type: 'dex', id, attributes: { name } })),
    ],
  };
}

function candlesPayload(base: string, quote: string, endSec: number, count: number, closePrice: number) {
  const ohlcv_list = Array.from({ length: count }, (_, idx) => {
    const openSec = endSec - (idx + 1) * 60;
    return [openSec, closePrice, closePrice, closePrice, closePrice, 100];
  });
  return { meta: { base: { address: base }, quote: { address: quote } }, data: { attributes: { ohlcv_list } } };
}

function setup(overrides?: {
  tokenPools?: PoolComparisonProvider['tokenPools'];
  poolOhlcv?: PoolComparisonProvider['poolOhlcv'];
  registry?: OrientationRegistry;
  limiter?: { limit: (input: { key: string }) => Promise<{ success: boolean }> };
  initialNowMs?: number;
}) {
  let nowMs = overrides?.initialNowMs ?? NOW_MS;
  const clock = () => nowMs;
  const advance = (ms: number) => { nowMs += ms; };
  const log = vi.fn();
  const limit = overrides?.limiter?.limit ?? vi.fn(async () => ({ success: true }));

  const provider: PoolComparisonProvider = {
    walletTrades: vi.fn(async () => ({ data: [] })),
    tokenPools: vi.fn(
      overrides?.tokenPools ??
        (async () =>
          discoveryPayload([
            { pool: ORCA, dexName: 'Orca' },
            { pool: RAY_CLMM, dexName: 'Raydium (CLMM)' },
            { pool: RAY_AMM, dexName: 'Raydium' },
          ])),
    ),
    poolOhlcv: vi.fn(
      overrides?.poolOhlcv ??
        (async (poolAddress) => {
          const price = poolAddress === ORCA ? 57.1 : poolAddress === RAY_CLMM ? 56.9 : 56.7;
          return candlesPayload(WSOL, USDC, Math.floor(NOW_MS / 60_000) * 60, 12, price);
        }),
    ),
  };

  const app = createApp({
    clock,
    liveEnabled: true,
    poolComparisonEnabled: true,
    pairPoolComparisonEnabled: true,
    limiter: { limit },
    log,
    pairPoolComparison: createPairPoolComparisonHandler(provider, { clock, registry: overrides?.registry }),
  });

  const post = (body: unknown) => app.fetch(request(body));
  return { app, provider, log, limit, advance, post };
}

describe('pair pool comparison contract (T010)', () => {
  it('rejects invalid Base58, non-32-byte address, identical mints, invalid window, extra fields, and oversized bodies without upstream calls', async () => {
    const { post, provider } = setup();

    await assertError(await post({ sellMint: 'not-base58!', buyMint: USDC, windowMinutes: 15 }), 400, 'INVALID_REQUEST');
    await assertError(
      await post({ sellMint: bs58.encode(new Uint8Array(31).fill(1)), buyMint: USDC, windowMinutes: 15 }),
      400,
      'INVALID_REQUEST',
    );
    await assertError(await post({ sellMint: WSOL, buyMint: WSOL, windowMinutes: 15 }), 400, 'INVALID_REQUEST');
    await assertError(await post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 30 }), 400, 'INVALID_REQUEST');
    await assertError(
      await post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15, extra: true }),
      400,
      'INVALID_REQUEST',
    );

    const oversized = { sellMint: WSOL, buyMint: USDC, windowMinutes: 15, pad: 'x'.repeat(2100) };
    await assertError(await post(oversized), 413, 'TOO_LARGE');

    expect(provider.tokenPools).not.toHaveBeenCalled();
    expect(provider.poolOhlcv).not.toHaveBeenCalled();
  });

  it('enforces call ceilings, orientation modes (mint, base_literal, unverified), OpenAPI schema, and log hygiene', async () => {
    const { post, provider, log } = setup();
    const endSec = Math.floor(NOW_MS / 60_000) * 60;

    // 1. SOL -> USDC uses `mint` (`as_is`) -> passes token=WSOL, limit=17
    const solRes = await assertResponse(await post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), 200);
    expect(solRes).toMatchObject({
      status: 'available',
      ranked: true,
      commonMinutes: 12,
      poolsChecked: 3,
      poolsCompared: 3,
      poolsFailed: 0,
    });
    expect(solRes.pools[0]).toMatchObject({ poolAddress: ORCA, rank: 1, minutesLed: 12 });
    expect(provider.tokenPools).toHaveBeenCalledTimes(2);
    expect(provider.tokenPools).toHaveBeenCalledWith(WSOL, expect.any(AbortSignal));
    expect(provider.tokenPools).toHaveBeenCalledWith(USDC, expect.any(AbortSignal));
    expect(provider.poolOhlcv).toHaveBeenCalledTimes(3);
    for (const call of vi.mocked(provider.poolOhlcv).mock.calls) {
      expect(call[1]).toBe(endSec);
      expect(call[3]).toBe(WSOL);
      expect(call[4]).toBe(17);
    }
    const rawJson = JSON.stringify(solRes);
    expect(rawJson).not.toContain('ohlcv_list');
    expect(rawJson).not.toContain('pro-api.coingecko.com');

    expect(log).toHaveBeenCalledTimes(1);
    const logRecord = log.mock.calls[0]![0];
    expect(logRecord).toMatchObject({ route: 'pair-pool-comparison', statusClass: 2, upstreamCalls: 5 });
    expect(JSON.stringify(logRecord)).not.toContain(WSOL);
    expect(JSON.stringify(logRecord)).not.toContain(USDC);

    // 2. USDC -> SOL uses `base_literal` -> passes token='base', limit=62, and picks lowest USDC/wSOL (= highest wSOL/USDC = RAY_AMM)
    vi.mocked(provider.tokenPools).mockClear();
    vi.mocked(provider.poolOhlcv).mockClear();
    const usdcRes = await assertResponse(await post({ sellMint: USDC, buyMint: WSOL, windowMinutes: 60 }), 200);
    expect(usdcRes).toMatchObject({ status: 'insufficient_data', insufficientReason: 'LOW_COMMON_MINUTES', commonMinutes: 12 });
    expect(provider.poolOhlcv).toHaveBeenCalledTimes(3);
    for (const call of vi.mocked(provider.poolOhlcv).mock.calls) {
      expect(call[3]).toBe('base');
      expect(call[4]).toBe(62);
    }

    // 3. Unprobed pair issues ZERO OHLCV calls; every pool is disclosed, none selected or counted as failed
    vi.mocked(provider.poolOhlcv).mockClear();
    const unprobedPool = key(77);
    vi.mocked(provider.tokenPools).mockResolvedValueOnce(discoveryPayload([{ pool: unprobedPool, base: JUP, quote: WSOL }]));
    const jupRes = await assertResponse(await post({ sellMint: JUP, buyMint: WSOL, windowMinutes: 15 }), 200);
    expect(provider.poolOhlcv).not.toHaveBeenCalled();
    expect(jupRes).toMatchObject({
      status: 'insufficient_data',
      ranked: false,
      poolsChecked: 0,
      poolsCompared: 0,
      poolsFailed: 0,
      pools: [],
      notCompared: [{ poolAddress: unprobedPool, dex: 'Orca', reason: 'ORIENTATION_UNVERIFIED' }],
    });
  });

  it('compares all verified pools and discloses an unverified pool that precedes one (US1)', async () => {
    const { post, provider } = setup({ tokenPools: async () => solUsdcMeteoraAheadPage() });
    const body = await assertResponse(await post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), 200);
    expect(body).toMatchObject({ status: 'available', ranked: true, poolsChecked: 3, poolsCompared: 3, poolsFailed: 0 });
    expect(body.pools.map((p) => [p.poolAddress, p.selectionOrder]).sort()).toEqual(
      [[ORCA, 1], [RAY_CLMM, 2], [RAY_AMM, 3]].sort(),
    );
    expect(body.pools.every((p) => !('providerRank' in p))).toBe(true);
    expect(body.notCompared).toEqual([{ poolAddress: METEORA_UNVERIFIED, dex: 'Meteora', reason: 'ORIENTATION_UNVERIFIED' }]);
    const fetched = vi.mocked(provider.poolOhlcv).mock.calls.map((call) => call[0]);
    expect(fetched).toHaveLength(3);
    expect(fetched).not.toContain(METEORA_UNVERIFIED);
  });

  it('reports a cap overflow of verified pools as SELECTION_CAP, never duplicated in pools (US1)', async () => {
    const extra = key(61);
    const registry: OrientationRegistry = [...PAIR_ORIENTATION_MODES, ...PAIR_ORIENTATION_MODES
      .filter((e) => e.poolAddress === ORCA)
      .map((e) => ({ ...e, poolAddress: extra }))];
    const { post } = setup({
      registry,
      tokenPools: async () =>
        discoveryPayload([
          { pool: ORCA, dexName: 'Orca' },
          { pool: RAY_CLMM, dexName: 'Raydium (CLMM)' },
          { pool: RAY_AMM, dexName: 'Raydium' },
          { pool: extra, dexName: 'Orca' },
        ]),
    });
    const body = await assertResponse(await post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), 200);
    expect(body.pools).toHaveLength(3);
    expect(body.notCompared).toHaveLength(1);
    expect(body.notCompared![0]).toMatchObject({ reason: 'SELECTION_CAP' });
    expect(body.pools.map((p) => p.poolAddress)).not.toContain(body.notCompared![0]!.poolAddress);
  });

  it('keeps a selected pool with no candles as partial without counting a technical failure (US1)', async () => {
    const endSec = Math.floor(NOW_MS / 60_000) * 60;
    const { post } = setup({
      poolOhlcv: async (pool) =>
        pool === RAY_AMM
          ? { meta: { base: { address: WSOL }, quote: { address: USDC } }, data: { attributes: { ohlcv_list: [] } } }
          : candlesPayload(WSOL, USDC, endSec, 12, pool === ORCA ? 57.1 : 56.9),
    });
    const body = await assertResponse(await post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), 200);
    expect(body).toMatchObject({ status: 'partial', ranked: true, poolsChecked: 3, poolsCompared: 2, poolsFailed: 0 });
    expect(body.pools.find((p) => p.poolAddress === RAY_AMM)).toMatchObject({ status: 'no_data', failureReason: null, rank: null });
  });

  it('marks an ordered-metadata mismatch as unverified on the selected row, not a fetch error (US1)', async () => {
    const endSec = Math.floor(NOW_MS / 60_000) * 60;
    const { post } = setup({
      poolOhlcv: async (pool) =>
        pool === RAY_AMM ? candlesPayload(USDC, WSOL, endSec, 12, 0.0176) : candlesPayload(WSOL, USDC, endSec, 12, pool === ORCA ? 57.1 : 56.9),
    });
    const body = await assertResponse(await post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), 200);
    expect(body).toMatchObject({ status: 'partial', poolsChecked: 3, poolsCompared: 2, poolsFailed: 0 });
    expect(body.pools.find((p) => p.poolAddress === RAY_AMM)).toMatchObject({ failureReason: 'ORIENTATION_UNVERIFIED', rank: null });
  });

  it('reports discovery scope and distinguishes no match, unverified-only and unavailable (US2)', async () => {
    // Verified pair: scope states rows searched and unique matches.
    const full = setup();
    const ok = await assertResponse(await full.post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), 200);
    expect(ok.discovery).toEqual({
      sides: [{ side: 'sell', status: 'success', rowsSearched: 3 }, { side: 'buy', status: 'success', rowsSearched: 3 }],
      uniqueMatches: 3,
    });

    // Rows exist but none match the exact pair -> NO_POOLS with a nonzero searched scope.
    const noMatch = setup({
      tokenPools: async () => discoveryPayload([{ pool: key(70), base: JUP, quote: USDC }, { pool: key(71), base: JUP, quote: WSOL }]),
    });
    const none = await assertResponse(await noMatch.post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), 200);
    expect(none).toMatchObject({
      status: 'insufficient_data',
      insufficientReason: 'NO_POOLS',
      poolsChecked: 0,
      discovery: { sides: [{ side: 'sell', status: 'success', rowsSearched: 2 }, { side: 'buy', status: 'success', rowsSearched: 2 }], uniqueMatches: 0 },
    });
    expect(noMatch.provider.poolOhlcv).not.toHaveBeenCalled();

    // Matches exist but all unverified -> NO_VERIFIED_POOLS, never NO_POOLS.
    const unverified = setup({ tokenPools: async () => discoveryPayload([{ pool: key(72), base: JUP, quote: WSOL }]) });
    const unv = await assertResponse(await unverified.post({ sellMint: JUP, buyMint: WSOL, windowMinutes: 15 }), 200);
    expect(unv).toMatchObject({
      status: 'insufficient_data',
      insufficientReason: 'NO_VERIFIED_POOLS',
      poolsFailed: 0,
      discovery: { sides: [{ side: 'sell', status: 'success', rowsSearched: 1 }, { side: 'buy', status: 'success', rowsSearched: 1 }], uniqueMatches: 1 },
    });

    // Upstream failure is a typed error, never an empty successful search.
    const failing = setup({ tokenPools: async () => { throw new UpstreamTimeoutError(); } });
    await assertError(await failing.post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), 504, 'UPSTREAM_TIMEOUT');
  });

  it('returns the latest shared-minute snapshot with exact gaps, schema-valid (US5)', async () => {
    const { post } = setup();
    const body = await assertResponse(await post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), 200);
    const endSec = Math.floor(NOW_MS / 60_000) * 60;
    expect(body.latestSharedMinute!.closedAt).toBe(new Date(endSec * 1000).toISOString());
    const byPool = Object.fromEntries(body.latestSharedMinute!.pools.map((p) => [p.poolAddress, p]));
    expect(byPool[ORCA]).toEqual({ poolAddress: ORCA, close: '57.1', gapFromHighest: '0', isHighest: true });
    expect(byPool[RAY_CLMM]).toEqual({ poolAddress: RAY_CLMM, close: '56.9', gapFromHighest: '0.2', isHighest: false });
    expect(byPool[RAY_AMM]).toEqual({ poolAddress: RAY_AMM, close: '56.7', gapFromHighest: '0.4', isHighest: false });
    expect(body.singlePoolClose).toBeNull();
  });

  it('gives null snapshot when nothing was compared (US5)', async () => {
    const { post } = setup({ tokenPools: async () => discoveryPayload([{ pool: key(72), base: JUP, quote: WSOL }]) });
    const body = await assertResponse(await post({ sellMint: JUP, buyMint: WSOL, windowMinutes: 15 }), 200);
    expect(body.latestSharedMinute).toBeNull();
    expect(body.singlePoolClose).toBeNull();
  });

  it('caps concurrent OHLCV fetches at 2 in flight', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers: Array<() => void> = [];
    const { post } = setup({
      poolOhlcv: async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise<void>((resolve) => { resolvers.push(resolve); });
        inFlight -= 1;
        return candlesPayload(WSOL, USDC, Math.floor(NOW_MS / 60_000) * 60, 10, 57);
      },
    });

    const resPromise = post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 });
    // Flush discovery microtasks
    for (let i = 0; i < 40 && resolvers.length < 2; i += 1) {
      await Promise.resolve();
    }
    expect(inFlight).toBe(2);
    expect(maxInFlight).toBe(2);
    resolvers.splice(0, 2).forEach((fn) => fn());
    for (let i = 0; i < 40 && resolvers.length < 1; i += 1) {
      await Promise.resolve();
    }
    expect(maxInFlight).toBe(2);
    resolvers.splice(0).forEach((fn) => fn());

    await assertResponse(await resPromise, 200);
    expect(maxInFlight).toBe(2);
  });

  it('maps limiter 429, discovery 429, discovery 401/403, per-pool failure (partial), and deadline skip cleanly', async () => {
    // Limiter 429
    const limited = setup({ limiter: { limit: async () => ({ success: false }) } });
    expect((await assertError(await limited.post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), 429, 'RATE_LIMITED')).headers.get('retry-after')).toBe('60');

    // Discovery 429 -> UPSTREAM_THROTTLED + Retry-After
    const throttled = setup({ tokenPools: async () => { throw new UpstreamThrottledError(19); } });
    expect((await assertError(await throttled.post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), 503, 'UPSTREAM_THROTTLED')).headers.get('retry-after')).toBe('19');

    // Discovery 401/403 -> SERVICE_UNAVAILABLE
    const authFail = setup({ tokenPools: async () => { throw new UpstreamAuthError(); } });
    await assertError(await authFail.post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), 503, 'SERVICE_UNAVAILABLE');

    // Per-pool OHLCV failure (one fails, two succeed >= threshold) -> partial
    const partial = setup({
      poolOhlcv: async (pool) => {
        if (pool === RAY_AMM) throw new UpstreamUnavailableError();
        return candlesPayload(WSOL, USDC, Math.floor(NOW_MS / 60_000) * 60, 10, pool === ORCA ? 57.1 : 56.9);
      },
    });
    const partialBody = await assertResponse(await partial.post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), 200);
    expect(partialBody).toMatchObject({ status: 'partial', ranked: true, poolsChecked: 3, poolsCompared: 2, poolsFailed: 1 });
    expect(partialBody.pools.find((p) => p.poolAddress === RAY_AMM)).toMatchObject({
      status: 'failed',
      failureReason: 'UPSTREAM_ERROR',
      rank: null,
    });

    // Deadline budget exceeded -> remaining pools skipped/DEADLINE
    let fetchOrder = 0;
    const deadlineSetup = setup({
      poolOhlcv: async (pool) => {
        // Selection order is by liquidity/address, so trigger on the first fetch rather than a named pool.
        if (fetchOrder++ === 0) deadlineSetup.advance(7_500); // leaving < 3000ms for queued 3rd pool
        return candlesPayload(WSOL, USDC, Math.floor(NOW_MS / 60_000) * 60, 10, pool === ORCA ? 57.1 : 56.9);
      },
    });
    const deadlineBody = await assertResponse(await deadlineSetup.post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), 200);
    expect(deadlineBody.pools.some((p) => p.status === 'skipped' && p.failureReason === 'DEADLINE')).toBe(true);

    // Timeout on 1 pool still maps to failed/UPSTREAM_ERROR without retrying
    const timeoutSetup = setup({
      poolOhlcv: async (pool) => {
        if (pool === RAY_CLMM) throw new UpstreamTimeoutError();
        return candlesPayload(WSOL, USDC, Math.floor(NOW_MS / 60_000) * 60, 10, 57);
      },
    });
    const timeoutBody = await assertResponse(await timeoutSetup.post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), 200);
    expect(timeoutBody).toMatchObject({ status: 'partial', poolsFailed: 1 });
    expect(timeoutSetup.provider.poolOhlcv).toHaveBeenCalledTimes(3);
  });

  it('finds a pool that appears only in the buy-token search, with exact dedupe across sides (US3)', async () => {
    const buyOnly = key(90);
    const { post, provider } = setup({
      tokenPools: async (mint) => mint === WSOL
        ? discoveryPayload([{ pool: ORCA, dexName: 'Orca' }, { pool: RAY_CLMM, dexName: 'Raydium (CLMM)' }])
        : discoveryPayload([{ pool: ORCA, dexName: 'Orca' }, { pool: RAY_AMM, dexName: 'Raydium' }, { pool: buyOnly, base: JUP, quote: USDC }]),
    });
    const body = await assertResponse(await post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), 200);
    expect(body.pools.map((p) => p.poolAddress).sort()).toEqual([ORCA, RAY_CLMM, RAY_AMM].sort());
    expect(body.discovery).toEqual({
      sides: [{ side: 'sell', status: 'success', rowsSearched: 2 }, { side: 'buy', status: 'success', rowsSearched: 3 }],
      uniqueMatches: 3,
    });
    expect(provider.tokenPools).toHaveBeenCalledTimes(2);
    expect(provider.poolOhlcv).toHaveBeenCalledTimes(3);
  });

  it('works the same for the reverse direction and quarantines a pool seen with conflicting orientation (US3)', async () => {
    const { post } = setup({
      tokenPools: async (mint) => mint === USDC
        ? discoveryPayload([{ pool: ORCA, base: WSOL, quote: USDC }])
        : discoveryPayload([{ pool: ORCA, base: USDC, quote: WSOL }]),
    });
    const body = await assertResponse(await post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), 200);
    expect(body.pools).toHaveLength(0);
    expect(body.notCompared).toEqual([{ poolAddress: ORCA, dex: 'Orca', reason: 'ORIENTATION_UNVERIFIED' }]);
  });

  it('keeps a useful one-side answer and reports the failed side as unavailable (US3)', async () => {
    const { post, provider } = setup({
      tokenPools: async (mint) => {
        if (mint === USDC) throw new UpstreamUnavailableError();
        return discoveryPayload([{ pool: ORCA, dexName: 'Orca' }, { pool: RAY_CLMM, dexName: 'Raydium (CLMM)' }]);
      },
    });
    const body = await assertResponse(await post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), 200);
    expect(body.discovery).toEqual({
      sides: [{ side: 'sell', status: 'success', rowsSearched: 2 }, { side: 'buy', status: 'unavailable', rowsSearched: 0 }],
      uniqueMatches: 2,
    });
    expect(body.poolsCompared).toBe(2);
    expect(provider.tokenPools).toHaveBeenCalledTimes(2);
  });

  it('never calls a one-side-failed empty result a successful search, and has no retry (US3)', async () => {
    const { post, provider } = setup({
      tokenPools: async (mint) => {
        if (mint === WSOL) throw new UpstreamTimeoutError();
        return discoveryPayload([{ pool: key(70), base: JUP, quote: USDC }]);
      },
    });
    const body = await assertResponse(await post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), 200);
    expect(body.insufficientReason).toBe('NO_POOLS');
    expect(body.discovery.sides).toEqual([{ side: 'sell', status: 'unavailable', rowsSearched: 0 }, { side: 'buy', status: 'success', rowsSearched: 1 }]);
    expect(provider.tokenPools).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['auth over throttle', new UpstreamAuthError(), new UpstreamThrottledError(5), 503, 'SERVICE_UNAVAILABLE'],
    ['throttle over timeout', new UpstreamTimeoutError(), new UpstreamThrottledError(5), 503, 'UPSTREAM_THROTTLED'],
    ['timeout over unavailable', new UpstreamUnavailableError(), new UpstreamTimeoutError(), 504, 'UPSTREAM_TIMEOUT'],
  ] as const)('maps both-side failure by precedence: %s (US3)', async (_name, sellError, buyError, status, code) => {
    const { post, provider } = setup({
      tokenPools: async (mint) => { throw mint === WSOL ? sellError : buyError; },
    });
    await assertError(await post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }), status, code);
    expect(provider.tokenPools).toHaveBeenCalledTimes(2);
    expect(provider.poolOhlcv).not.toHaveBeenCalled();
  });

  it('starts both searches in one wave before any result is awaited and stays within 2 + 3 calls (US3)', async () => {
    const started: string[] = [];
    const releases: Array<() => void> = [];
    const { post, provider } = setup({
      tokenPools: (mint) => new Promise((resolve) => {
        started.push(mint);
        releases.push(() => resolve(discoveryPayload([{ pool: ORCA }, { pool: RAY_CLMM }, { pool: RAY_AMM }])));
      }),
    });
    const pending = post({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 });
    for (let i = 0; i < 40 && started.length < 2; i += 1) await Promise.resolve();
    expect(started.sort()).toEqual([USDC, WSOL].sort());
    releases.forEach((release) => release());
    await assertResponse(await pending, 200);
    expect(vi.mocked(provider.tokenPools).mock.calls.length + vi.mocked(provider.poolOhlcv).mock.calls.length).toBe(5);
  });
});

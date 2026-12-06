import { describe, expect, it, vi } from 'vitest';
import { createApp, type RequestScope } from '../../src/app';
import type { Env } from '../../src/config';
import worker from '../../src/index';

const endpoint = (path: string, init?: RequestInit) => new Request(`https://example.test/api/v1/${path}`, init);
const post = (path: string, body: string, contentType = 'application/json') => endpoint(path, { method: 'POST', body, headers: { 'Content-Type': contentType } });
const make = (success = true, liveEnabled = true) => {
  const handle = vi.fn(async () => ({ value: 'ok' }));
  const limiter = { limit: vi.fn(async () => ({ success })) };
  const log = vi.fn();
  const app = createApp({ clock: () => 0, liveEnabled, limiter, log, walletTrades: handle });
  return { app, handle, limiter, log };
};

describe('API guardrails', () => {
  it('serves health without using live credentials or counting quota', async () => {
    const { app, limiter, handle } = make(false, false);
    const r = await app.fetch(endpoint('health'));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ status: 'ok' });
    expect(r.headers.get('Cache-Control')).toBe('no-store');
    expect(r.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(limiter.limit).not.toHaveBeenCalled();
    expect(handle).not.toHaveBeenCalled();
  });

  it.each([
    [endpoint('missing'), 404, 'NOT_FOUND'],
    [endpoint('wallet-trades'), 405, 'METHOD_NOT_ALLOWED'],
    [post('wallet-trades', 'a'.repeat(2049)), 413, 'TOO_LARGE'],
    [post('wallet-trades', '{}', 'text/plain'), 400, 'INVALID_REQUEST'],
    [post('wallet-trades', '{'), 400, 'INVALID_REQUEST'],
  ])('emits a JSON error for invalid requests', async (req, status, code) => {
    const { app, handle } = make();
    const r = await app.fetch(req);
    expect(r.status).toBe(status);
    expect(await r.json()).toMatchObject({ error: { code } });
    if (status === 405) expect(r.headers.get('Allow')).toBe('POST');
    expect(handle).not.toHaveBeenCalled();
  });

  it('rate-limits POST and never logs identifying fields', async () => {
    const { app, handle, log } = make(false);
    const r = await app.fetch(endpoint('wallet-trades', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.42' } }));
    expect(r.status).toBe(429);
    expect(r.headers.get('Retry-After')).toBe('60');
    expect(JSON.stringify(log.mock.calls)).not.toContain('203.0.113.42');
    expect(handle).not.toHaveBeenCalled();
  });

  it('short circuits valid requests when disabled', async () => {
    const { app, handle } = make(true, false);
    const r = await app.fetch(post('wallet-trades', '{}'));
    expect(r.status).toBe(503);
    expect(handle).not.toHaveBeenCalled();
  });
});

describe('Worker deadline', () => {
  it('returns typed timeout and cancels downstream work after 8 seconds', async () => {
    vi.useFakeTimers();
    try {
      let downstream: AbortSignal | undefined;
      const app = createApp({ clock: Date.now, liveEnabled: true, limiter: { limit: async () => ({ success: true }) },
        walletTrades: async (_, scope) => {
          downstream = scope.signal;
          return new Promise(() => {});
        },
      });
      const pending = app.fetch(post('wallet-trades', '{}'));
      await vi.advanceTimersByTimeAsync(7999);
      expect(downstream?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const reply = await pending;
      expect(downstream?.aborted).toBe(true);
      expect(reply.status).toBe(504);
      expect(await reply.json()).toMatchObject({ error: { code: 'UPSTREAM_TIMEOUT' } });
    } finally { vi.useRealTimers(); }
  });
});

describe('Pair pool comparison switch', () => {
  const pairBody = JSON.stringify({
    sellMint: 'So11111111111111111111111111111111111111112',
    buyMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    windowMinutes: 15,
  });

  it.each([undefined, false])('returns 404 before limiter and omits flag when gate is %s', async (enabled) => {
    const handler = vi.fn(async () => ({ status: 'insufficient_data' }));
    const limiter = { limit: vi.fn(async () => ({ success: true })) };
    const app = createApp({
      clock: () => 0, liveEnabled: true, limiter, pairPoolComparison: handler,
      ...(enabled === undefined ? {} : { pairPoolComparisonEnabled: enabled }),
    });
    const res = await app.fetch(post('pair-pool-comparison', pairBody));
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    expect((await app.fetch(endpoint('pair-pool-comparison'))).status).toBe(404);
    expect(await (await app.fetch(endpoint('health'))).json()).toEqual({ status: 'ok' });
    expect(limiter.limit).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([undefined, 'false', 'TRUE', 'true'])('applies Worker PAIR_POOL_COMPARISON_ENABLED=%s to health and dispatch', async (binding) => {
    const limit = vi.fn(async () => ({ success: true }));
    const readCredential = vi.fn(() => undefined);
    const env = {
      ...(binding === undefined ? {} : { PAIR_POOL_COMPARISON_ENABLED: binding }),
      LIVE_ANALYSIS_ENABLED: 'true',
      get COINGECKO_API_KEY() { return readCredential(); },
      ANALYSIS_LIMITER: { limit },
    } as unknown as Env;
    const h = await worker.fetch(endpoint('health'), env);
    expect(await h.json()).toEqual(binding === 'true' ? { status: 'ok', features: { pairPoolComparison: true } } : { status: 'ok' });
    expect(h.headers.get('Cache-Control')).toBe('no-store');
    expect(readCredential).not.toHaveBeenCalled();
    const res = await worker.fetch(endpoint('pair-pool-comparison'), env);
    expect(res.status).toBe(binding === 'true' ? 405 : 404);
    if (res.status === 405) expect(res.headers.get('Allow')).toBe('POST');
    if (binding !== 'true') expect(readCredential).not.toHaveBeenCalled();
    expect(limit).not.toHaveBeenCalled();
  });

  it('enforces POST-only, rate limiter and no-store when enabled', async () => {
    const handler = vi.fn(async (_: unknown, scope: RequestScope) => {
      scope.analysisOutcome = 'available';
      return { status: 'available' };
    });
    const limiter = { limit: vi.fn(async () => ({ success: true })) };
    const log = vi.fn();
    const app = createApp({ clock: () => 0, liveEnabled: true, pairPoolComparisonEnabled: true, limiter, log, pairPoolComparison: handler });
    const getRes = await app.fetch(endpoint('pair-pool-comparison'));
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get('Allow')).toBe('POST');
    const okRes = await app.fetch(post('pair-pool-comparison', pairBody));
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('Cache-Control')).toBe('no-store');
    expect(limiter.limit).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenLastCalledWith(expect.objectContaining({ route: 'pair-pool-comparison', statusClass: 2 }));
  });
});

const comparisonInput = { walletAddress: '11111111111111111111111111111111', tradeId: 'synthetic-trade-id' };
const comparisonBody = JSON.stringify(comparisonInput);

function comparisonApp(poolComparisonEnabled?: boolean, success = true, liveEnabled = true) {
  const comparison = vi.fn(async (_: unknown, scope: RequestScope) => {
    scope.analysisOutcome = 'available';
    return { comparison: { status: 'available' } };
  });
  const limiter = { limit: vi.fn(async () => ({ success })) };
  const log = vi.fn();
  const app = createApp({ clock: () => 0, liveEnabled, limiter, log, poolComparison: comparison,
    ...(poolComparisonEnabled === undefined ? {} : { poolComparisonEnabled }),
  });
  return { app, comparison, limiter, log };
}

describe('Pool comparison switch', () => {
  it.each([undefined, false])('returns exact off-health and 404 with gate %s', async (enabled) => {
    const { app, limiter, comparison } = comparisonApp(enabled);
    const req = post('pool-comparison', '{');
    const readBody = vi.spyOn(req.body!, 'getReader');
    const reply = await app.fetch(req);
    expect(reply.status).toBe(404);
    expect(await reply.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    expect((await app.fetch(endpoint('pool-comparison'))).status).toBe(404);
    expect(await (await app.fetch(endpoint('health'))).text()).toBe('{"status":"ok"}');
    expect(readBody).not.toHaveBeenCalled();
    expect(limiter.limit).not.toHaveBeenCalled();
    expect(comparison).not.toHaveBeenCalled();
  });

  it.each([undefined, 'false', 'TRUE', 'true'])('applies Worker binding %s to health and dispatch', async (binding) => {
    const limit = vi.fn(async () => ({ success: true }));
    const readCredential = vi.fn(() => undefined);
    const env = {
      ...(binding === undefined ? {} : { POOL_COMPARISON_ENABLED: binding }),
      LIVE_ANALYSIS_ENABLED: 'true',
      get COINGECKO_API_KEY() { return readCredential(); },
      ANALYSIS_LIMITER: { limit },
    } as unknown as Env;
    const health = await worker.fetch(endpoint('health'), env);
    expect(await health.json()).toEqual(binding === 'true' ? { status: 'ok', features: { poolComparison: true } } : { status: 'ok' });
    expect(health.headers.get('Cache-Control')).toBe('no-store');
    expect(readCredential).not.toHaveBeenCalled();
    const response = await worker.fetch(endpoint('pool-comparison'), env);
    expect(response.status).toBe(binding === 'true' ? 405 : 404);
    if (binding !== 'true') expect(readCredential).not.toHaveBeenCalled();
    expect(limit).not.toHaveBeenCalled();
  });

  it.each([
    ['method', () => endpoint('pool-comparison'), 405, 'METHOD_NOT_ALLOWED'],
    ['content type', () => post('pool-comparison', comparisonBody, 'text/plain'), 400, 'INVALID_REQUEST'],
    ['JSON syntax', () => post('pool-comparison', '{'), 400, 'INVALID_REQUEST'],
    ['missing values', () => post('pool-comparison', '{}'), 400, 'INVALID_REQUEST'],
    ['extra values', () => post('pool-comparison', JSON.stringify({ ...comparisonInput, poolAddress: comparisonInput.walletAddress })), 400, 'INVALID_REQUEST'],
    ['bad address', () => post('pool-comparison', JSON.stringify({ ...comparisonInput, walletAddress: 'bad' })), 400, 'INVALID_REQUEST'],
    ['empty trade ID', () => post('pool-comparison', JSON.stringify({ ...comparisonInput, tradeId: '' })), 400, 'INVALID_REQUEST'],
    ['over 2 KiB', () => post('pool-comparison', comparisonBody.padEnd(2049)), 413, 'TOO_LARGE'],
  ] as const)('validates %s before shared quota', async (_, request, status, code) => {
    const { app, limiter, comparison } = comparisonApp(true);
    const reply = await app.fetch(request());
    expect(reply.status).toBe(status);
    expect(await reply.json()).toMatchObject({ error: { code } });
    if (status === 405) expect(reply.headers.get('Allow')).toBe('POST');
    expect(limiter.limit).not.toHaveBeenCalled();
    expect(comparison).not.toHaveBeenCalled();
  });

  it('shares the existing limiter and returns 429 before checking live mode', async () => {
    const { app, limiter, comparison } = comparisonApp(true, false, false);
    const request = (path: string, body: string) => endpoint(path, {
      method: 'POST', body, headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.42' },
    });
    await app.fetch(request('wallet-trades', '{}'));
    const reply = await app.fetch(request('pool-comparison', comparisonBody));
    expect(reply.status).toBe(429);
    expect(reply.headers.get('Retry-After')).toBe('60');
    expect(limiter.limit.mock.calls).toEqual([[{ key: '203.0.113.42' }], [{ key: '203.0.113.42' }]]);
    expect(comparison).not.toHaveBeenCalled();
  });

  it('requires live mode after counting quota for a valid comparison', async () => {
    const { app, limiter, comparison } = comparisonApp(true, true, false);
    const reply = await app.fetch(post('pool-comparison', comparisonBody));
    expect(reply.status).toBe(503);
    expect(await reply.json()).toMatchObject({ error: { code: 'SERVICE_UNAVAILABLE' } });
    expect(limiter.limit).toHaveBeenCalledOnce();
    expect(comparison).not.toHaveBeenCalled();
  });

  it('dispatches validated data and logs only existing redacted fields and comparison outcome', async () => {
    const { app, comparison, log } = comparisonApp(true);
    const reply = await app.fetch(post('pool-comparison', comparisonBody.padEnd(2048)));
    expect(reply.status).toBe(200);
    expect(reply.headers.get('Cache-Control')).toBe('no-store');
    expect(await reply.json()).toEqual({ comparison: { status: 'available' } });
    expect(comparison).toHaveBeenCalledWith(comparisonInput, expect.objectContaining({ upstreamCalls: 0, cacheHit: false }));
    expect(log.mock.calls).toEqual([[{ requestId: expect.any(String), route: 'pool-comparison', statusClass: 2,
      durationMs: 0, analysisOutcome: 'available', upstreamCalls: 0, cacheHit: false }]]);
  });
});

describe('Route-specific deadline scope', () => {
  it.each([
    ['pool-comparison', comparisonBody, 10_000],
    ['pair-pool-comparison', JSON.stringify({ sellMint: 'So11111111111111111111111111111111111111112', buyMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', windowMinutes: 15 }), 10_000],
    ['wallet-trades', '{}', 8_000],
    ['trade-analysis', comparisonBody, 8_000],
  ] as const)('exposes and enforces the %s route deadline', async (route, body, duration) => {
    vi.useFakeTimers();
    try {
      let downstream: RequestScope | undefined;
      const handler = async (_: unknown, scope: RequestScope) => {
        downstream = scope;
        return new Promise(() => {});
      };
      const app = createApp({ clock: Date.now, liveEnabled: true, limiter: { limit: async () => ({ success: true }) },
        walletTrades: handler, tradeAnalysis: handler, poolComparisonEnabled: true, poolComparison: handler,
        pairPoolComparisonEnabled: true, pairPoolComparison: handler,
      });
      const pending = app.fetch(post(route, body));
      await vi.advanceTimersByTimeAsync(duration - 3000);
      expect(downstream?.deadlineMs).toBe(duration);
      expect(downstream?.remainingMs?.()).toBe(3000);
      await vi.advanceTimersByTimeAsync(2999);
      expect(downstream?.remainingMs?.()).toBe(1);
      expect(downstream?.signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const reply = await pending;
      expect(downstream?.remainingMs?.()).toBe(0);
      expect(downstream?.signal.aborted).toBe(true);
      expect(reply.status).toBe(504);
      expect(await reply.json()).toMatchObject({ error: { code: 'UPSTREAM_TIMEOUT' } });
    } finally { vi.useRealTimers(); }
  });
});

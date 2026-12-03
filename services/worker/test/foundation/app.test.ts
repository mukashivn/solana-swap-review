import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app';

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

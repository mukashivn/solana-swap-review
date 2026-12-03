import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyzePoolTrade, getHealth, listWalletTrades } from '../src/lib/api/client';
import { ApiError, parseRetryAfter } from '../src/lib/api/errors';

const request = { walletAddress: '11111111111111111111111111111111' };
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

  it('reads health via GET and returns successful JSON', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({ status: 'ok' }));
    vi.stubGlobal('fetch', fetch);

    await expect(getHealth()).resolves.toEqual({ status: 'ok' });
    expect(fetch).toHaveBeenCalledWith('/api/v1/health', expect.objectContaining({ method: 'GET' }));
  });

  it('aborts a stalled request at ten seconds, not before', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<typeof globalThis.fetch>((_, init) => responseOnAbort(init!.signal!));
    vi.stubGlobal('fetch', fetch);
    const pending = listWalletTrades(request);
    const failure = expect(pending).rejects.toMatchObject({ name: 'ApiError', code: 'CLIENT_TIMEOUT' });
    const signal = fetch.mock.calls[0]![1]!.signal!;

    await vi.advanceTimersByTimeAsync(9_999);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal.aborted).toBe(true);
    await failure;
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

  it('preserves the typed rate-limit envelope and retry delay', async () => {
    const error = { code: 'RATE_LIMITED', message: 'Attempt limit reached.', requestId: 'req-429' };
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ error }, {
      status: 429, headers: { 'Retry-After': '30' },
    })));
    const result = await listWalletTrades(request).catch((failure: unknown) => failure);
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

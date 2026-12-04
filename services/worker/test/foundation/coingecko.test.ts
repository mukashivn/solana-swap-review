import { describe, expect, it, vi } from 'vitest';
import { createCoinGeckoProvider } from '../../src/providers/coingecko';
import { UpstreamAuthError, UpstreamSchemaError, UpstreamThrottledError, UpstreamTimeoutError, UpstreamUnavailableError } from '../../src/providers/types';

const wallet = '11111111111111111111111111111111';
const pool = 'So11111111111111111111111111111111111111112';
const baseMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const baseUrl = 'https://pro-api.coingecko.com/api/v3/onchain/networks/solana';
const key = 'test-key';

function mockFetch(handler: (url: URL, init?: RequestInit) => Promise<Response> | Response) {
  return vi.fn<typeof fetch>((input, init) => Promise.resolve(handler(new URL(String(input)), init)));
}

function expectRequest(url: URL, exact: string, init?: RequestInit) {
  const expected = new URL(exact);
  expect(url.origin).toBe(expected.origin);
  expect(url.pathname).toBe(expected.pathname);
  expect([...url.searchParams]).toEqual([...expected.searchParams]);
  expect(init?.method).toBe('GET');
  // workerd rejects redirect: 'error'; use 'manual' and treat any 3xx as unavailable.
  expect(init?.redirect).toBe('manual');
  expect(new Headers(init?.headers).get('x-cg-pro-api-key')).toBe(key);
}

describe('CoinGecko Pro adapter', () => {
  it('sends only the wallet endpoint with fixed flags and an opaque cursor', async () => {
    const fetcher = mockFetch((url, init) => {
      expectRequest(url, `${baseUrl}/wallets/${wallet}/trades?per_page=50&include_anomalous=false&cursor=page%2Btwo%2F%3D`, init);
      return Response.json({ data: [] });
    });
    const provider = createCoinGeckoProvider(key, fetcher);
    await expect(provider.walletTrades(wallet, 'page+two/=', new AbortController().signal)).resolves.toEqual({ data: [] });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('sends only the minute OHLCV endpoint with fixed options and cutoff', async () => {
    const fetcher = mockFetch((url, init) => {
      expectRequest(url, `${baseUrl}/pools/${pool}/ohlcv/minute?aggregate=1&limit=12&currency=token&token=base&include_empty_intervals=false&before_timestamp=1700000000`, init);
      return Response.json({ data: { attributes: { ohlcv_list: [] } } });
    });
    await expect(createCoinGeckoProvider(key, fetcher).poolOhlcv(pool, 1_700_000_000, new AbortController().signal)).resolves.toEqual({ data: { attributes: { ohlcv_list: [] } } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('discovers pools on the Pro mint endpoint with only page one and required relationships', async () => {
    const fetcher = mockFetch(() => Response.json({ data: [], included: [] }));
    const provider = createCoinGeckoProvider(key, fetcher);
    expect(provider.tokenPools).toBeTypeOf('function');
    await expect(provider.tokenPools(baseMint, new AbortController().signal)).resolves.toEqual({ data: [], included: [] });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expectRequest(new URL(String(url)), `${baseUrl}/tokens/${baseMint}/pools?page=1&include=base_token,quote_token,dex`, init);
  });

  it('uses the requested mint in the exact peer minute OHLCV query', async () => {
    const fetcher = mockFetch(() => Response.json({ data: {} }));
    await expect(createCoinGeckoProvider(key, fetcher).poolOhlcv(pool, 1_699_999_999, new AbortController().signal, baseMint)).resolves.toEqual({ data: {} });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expectRequest(new URL(String(url)), `${baseUrl}/pools/${pool}/ohlcv/minute?aggregate=1&limit=12&currency=token&token=${baseMint}&include_empty_intervals=false&before_timestamp=1699999999`, init);
  });

  it.each(['https://example.invalid/pools', '111111111111111111111111111111111'])('rejects invalid discovery mint %s before fetching', async (mint) => {
    const fetcher = mockFetch(() => Response.json({ data: [] }));
    const provider = createCoinGeckoProvider(key, fetcher);
    expect(provider.tokenPools).toBeTypeOf('function');
    await expect(provider.tokenPools(mint, new AbortController().signal)).rejects.toBeInstanceOf(UpstreamSchemaError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(['base', 'quote', '', '111111111111111111111111111111111', `${baseMint}&limit=99`])('rejects invalid explicit OHLCV mint %s before fetching', async (mint) => {
    const fetcher = mockFetch(() => Response.json({ data: [] }));
    const provider = createCoinGeckoProvider(key, fetcher);
    await expect(provider.poolOhlcv(pool, 1_699_999_999, new AbortController().signal, mint)).rejects.toBeInstanceOf(UpstreamSchemaError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  const comparisonCalls = {
    discovery: (provider: ReturnType<typeof createCoinGeckoProvider>, signal: AbortSignal) => provider.tokenPools(baseMint, signal),
    peer: (provider: ReturnType<typeof createCoinGeckoProvider>, signal: AbortSignal) => provider.poolOhlcv(pool, 1_699_999_999, signal, baseMint),
  };

  describe.each(Object.entries(comparisonCalls))('%s request', (_name, call) => {
    it('rejects redirects without following or retrying', async () => {
      const fetcher = mockFetch(() => new Response(null, { status: 302, headers: { Location: 'https://example.invalid/' } }));
      const provider = createCoinGeckoProvider(key, fetcher);
      await expect(async () => call(provider, new AbortController().signal)).rejects.toBeInstanceOf(UpstreamUnavailableError);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetcher.mock.calls[0]?.[1]?.redirect).toBe('manual');
    });

    it('preserves throttling without retrying', async () => {
      const fetcher = mockFetch(() => new Response(null, { status: 429, headers: { 'Retry-After': '20' } }));
      const provider = createCoinGeckoProvider(key, fetcher);
      const error = await Promise.resolve().then(() => call(provider, new AbortController().signal)).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(UpstreamThrottledError);
      expect(error).toHaveProperty('retryAfterSeconds', 20);
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it('times out at three seconds without retrying', async () => {
      vi.useFakeTimers();
      try {
        const fetcher = mockFetch((_url, init) => new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }));
        const provider = createCoinGeckoProvider(key, fetcher);
        const outcome = Promise.resolve().then(() => call(provider, new AbortController().signal)).catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(2_999);
        expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(await outcome).toBeInstanceOf(UpstreamTimeoutError);
        expect(fetcher).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it.each([401, 403, 404, 500])('classifies status %d without retries or disclosing upstream response body', async (status) => {
    const fetcher = mockFetch(() => new Response('arbitrary upstream text', { status }));
    const provider = createCoinGeckoProvider(key, fetcher);
    await expect(provider.walletTrades(wallet, undefined, new AbortController().signal)).rejects.toBeInstanceOf(
      status === 401 || status === 403 ? UpstreamAuthError : UpstreamUnavailableError,
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([['20', 20], ['0', undefined], ['2.5', undefined], ['99999999999999999999', undefined]])(
    'sanitizes Retry-After %s into positive safe seconds only', async (header, seconds) => {
      const fetcher = mockFetch(() => new Response(null, { status: 429, headers: { 'Retry-After': header } }));
      const provider = createCoinGeckoProvider(key, fetcher);
      const error = await provider.walletTrades(wallet, undefined, new AbortController().signal).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(UpstreamThrottledError);
      expect((error as UpstreamThrottledError).retryAfterSeconds).toBe(seconds);
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );

  it.each([301, 302, 307, 308])('treats redirect status %d as unavailable without following it', async (status) => {
    const fetcher = mockFetch(() => new Response(null, { status, headers: { Location: 'https://example.invalid/' } }));
    const provider = createCoinGeckoProvider(key, fetcher);
    await expect(provider.walletTrades(wallet, undefined, new AbortController().signal)).rejects.toBeInstanceOf(UpstreamUnavailableError);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('treats an opaque manual-redirect response as unavailable', async () => {
    const opaque = { ok: false, status: 0, type: 'opaqueredirect', headers: new Headers(), body: null } as unknown as Response;
    const provider = createCoinGeckoProvider(key, mockFetch(() => opaque));
    await expect(provider.walletTrades(wallet, undefined, new AbortController().signal)).rejects.toBeInstanceOf(UpstreamUnavailableError);
  });

  it('classifies invalid JSON as schema error', async () => {
    const provider = createCoinGeckoProvider(key, mockFetch(() => new Response('not JSON')));
    await expect(provider.walletTrades(wallet, undefined, new AbortController().signal)).rejects.toBeInstanceOf(UpstreamSchemaError);
  });

  it('classifies network failure without retaining raw error details', async () => {
    const provider = createCoinGeckoProvider(key, mockFetch(() => Promise.reject(new Error('private upstream details'))));
    const error = await provider.walletTrades(wallet, undefined, new AbortController().signal).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(UpstreamUnavailableError);
    expect(String(error)).not.toContain('private upstream details');
  });

  it('aborts response body consumption at the 3-second deadline', async () => {
    vi.useFakeTimers();
    try {
      const fetcher = mockFetch((_url, init) => new Response(new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
        },
      })));
      const provider = createCoinGeckoProvider(key, fetcher);
      const outcome = provider.walletTrades(wallet, undefined, new AbortController().signal).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(2_999);
      expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await outcome).toBeInstanceOf(UpstreamTimeoutError);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('honors the shared handler abort and skips already-aborted requests', async () => {
    const fetcher = mockFetch((_url, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    }));
    const abort = new AbortController();
    const provider = createCoinGeckoProvider(key, fetcher);
    const pending = provider.poolOhlcv(pool, 1_700_000_000, abort.signal);
    abort.abort();
    await expect(pending).rejects.toBeInstanceOf(UpstreamTimeoutError);
    await expect(provider.walletTrades(wallet, undefined, abort.signal)).rejects.toBeInstanceOf(UpstreamTimeoutError);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { createCoinGeckoProvider } from '../../src/providers/coingecko';
import { UpstreamSchemaError, UpstreamThrottledError, UpstreamTimeoutError, UpstreamUnavailableError } from '../../src/providers/types';

const pool = '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2';
const fromMint = 'So11111111111111111111111111111111111111112';
const toMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const identity = 'private-wallet-fixture';
const signature = 'private-signature-fixture';
const stamp = '2026-12-06T07:00:58.123Z';
const attributes = {
  block_timestamp: stamp,
  from_token_address: fromMint,
  to_token_address: toMint,
  from_token_amount: '10000000000000.000000000000000000000000000001',
  to_token_amount: '50000000000000.000000000000000000000000000001',
  is_anomalous: false,
  tx_from_address: identity,
  tx_hash: signature,
  kind: 'untrusted-direction',
};
const row = { id: signature, type: 'trade', attributes };
const signal = () => new AbortController().signal;
const mockFetch = (respond: (url: URL, init?: RequestInit) => Response | Promise<Response>) =>
  vi.fn<typeof fetch>((url, init) => Promise.resolve(respond(new URL(String(url)), init)));

describe('CoinGecko pool trades allowlisted adapter', () => {
  it('gets one exact page from the validated pool and projects only transient exact evidence', async () => {
    const fetcher = mockFetch(() => Response.json({ data: [row], links: { next: 'https://example.invalid' } }));
    const provider = createCoinGeckoProvider('fake-key', fetcher);
    const swaps = await provider.poolTrades(pool, signal());
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]?.[0]))
      .toBe(`https://pro-api.coingecko.com/api/v3/onchain/networks/solana/pools/${pool}/trades?per_page=20`);
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ method: 'GET', redirect: 'manual' });
    expect(swaps).toEqual([{
      timestampMs: Date.parse(stamp), fromMint, toMint, fromAmount: attributes.from_token_amount,
      toAmount: attributes.to_token_amount, anomalous: false,
    }]);
  });

  it('accepts an empty trade page without another provider call', async () => {
    const fetcher = mockFetch(() => Response.json({ data: [] }));
    await expect(createCoinGeckoProvider('key', fetcher).poolTrades(pool, signal())).resolves.toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('never dispatches a crafted pool path', async () => {
    const fetcher = mockFetch(() => Response.json({ data: [row] }));
    await expect(createCoinGeckoProvider('key', fetcher).poolTrades(`${pool}/../x?per_page=999`, signal()))
      .rejects.toBeInstanceOf(UpstreamSchemaError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    { data: {} }, { data: [{}] }, { data: Array.from({ length: 21 }, () => row) },
    ...[
      { block_timestamp: '2026-12-06' }, { to_token_address: 'bad-mint' },
      { from_token_amount: 123 }, { from_token_amount: '1e6' }, { is_anomalous: 'false' },
    ].map((overrides) => ({ data: [{ ...row, attributes: { ...attributes, ...overrides } }] })),
  ])('rejects a structurally malformed trade page without leaking fields or retrying (%#)', async (payload) => {
    const fetcher = mockFetch(() => Response.json(payload));
    const error = await createCoinGeckoProvider('key', fetcher).poolTrades(pool, signal()).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(UpstreamSchemaError);
    expect(String(error)).toBe('UpstreamSchemaError: Upstream data is invalid.');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('rejects redirects without following or retrying', async () => {
    const fetcher = mockFetch(() => new Response(null, { status: 307, headers: { Location: 'https://example.invalid/' } }));
    await expect(createCoinGeckoProvider('key', fetcher).poolTrades(pool, signal())).rejects.toBeInstanceOf(UpstreamUnavailableError);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[1]?.redirect).toBe('manual');
  });

  it('preserves the throttling class and Retry-After without exposing the body or retrying', async () => {
    const fetcher = mockFetch(() => new Response(`${identity} ${signature}`, { status: 429, headers: { 'Retry-After': '70' } }));
    const error = await createCoinGeckoProvider('key', fetcher).poolTrades(pool, signal()).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(UpstreamThrottledError);
    expect(error).toHaveProperty('retryAfterSeconds', 70);
    expect(String(error)).toBe('UpstreamThrottledError: Upstream request was throttled.');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('preserves an observed 429 even if fetch returns after cancellation', async () => {
    const controller = new AbortController();
    const fetcher = mockFetch(() => {
      controller.abort();
      return new Response(null, { status: 429, headers: { 'Retry-After': '70' } });
    });
    await expect(createCoinGeckoProvider('key', fetcher).poolTrades(pool, controller.signal))
      .rejects.toMatchObject({ name: 'UpstreamThrottledError', retryAfterSeconds: 70 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Sun, 06 Dec 2026 07:02:08 GMT', 70],
    ['Sunday, 06-Dec-26 07:02:08 GMT', 70],
    ['Sun Dec  6 07:02:08 2026', 70],
    ['Sun, 06 Dec 2026 07:00:58 GMT', undefined],
    ['Sat, 05 Dec 2026 07:00:58 GMT', undefined],
    ['Sat, 06 Dec 2026 07:02:08 GMT', undefined],
    ['Sun, 31 Feb 2026 07:02:08 GMT', undefined],
    ['2026-12-06T07:02:08.000Z', undefined],
  ])('sanitizes HTTP-date Retry-After %s', async (header, seconds) => {
    vi.useFakeTimers({ now: Date.parse(stamp) });
    try {
      const fetcher = mockFetch(() => new Response(null, { status: 429, headers: { 'Retry-After': header } }));
      const error = await createCoinGeckoProvider('key', fetcher).poolTrades(pool, signal()).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(UpstreamThrottledError);
      expect(error).toHaveProperty('retryAfterSeconds', undefined);
      expect(error).toHaveProperty('retryAfterDateSeconds', seconds);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('times out after three seconds and does not retry', async () => {
    vi.useFakeTimers();
    try {
      const fetcher = mockFetch((_url, init) => new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      }));
      const result = createCoinGeckoProvider('key', fetcher).poolTrades(pool, signal()).catch((reason: unknown) => reason);
      await vi.advanceTimersByTimeAsync(2_999);
      expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await result).toBeInstanceOf(UpstreamTimeoutError);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

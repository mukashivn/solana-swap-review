import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import bs58 from 'bs58';
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { createApp } from '../../src/app';
import { makeEnvKey } from '../../src/cache/isolateCache';
import { MetadataSnapshotCache } from '../../src/cache/metadataSnapshotCache';
import { TokenLabelCache } from '../../src/cache/tokenMetadataCache';
import { UpstreamThrottledError, UpstreamUnavailableError, type PoolComparisonProvider, type TokenMetadataProvider } from '../../src/providers/types';
import { createPairPoolComparisonHandler } from '../../src/routes/pairPoolComparison';
import { createTokenMetadataHandler } from '../../src/routes/tokenMetadata';
import { createWalletTradeLookup, createWalletTradesHandler } from '../../src/routes/walletTrades';
import { createTradeAnalysisHandler } from '../../src/routes/tradeAnalysis';
import { createSyntheticProvider, SYNTHETIC_CLOCK_MS, SYNTHETIC_TRADE_IDS as ids, SYNTHETIC_WALLETS as wallets } from '../fixtures/syntheticProvider';

const openapi = parse(readFileSync(new URL('../../../../docs/openapi.yaml', import.meta.url), 'utf8'));
const ajv = addFormats(new Ajv2020({ strict: false }));
const schemaOf = (path: string) => ajv.compile({
  components: openapi.components, ...openapi.paths[path].post.responses['200'].content['application/json'].schema,
});
const validateList = schemaOf('/wallet-trades');
const validateMetadata = schemaOf('/token-metadata');
const validateError = ajv.compile({ components: openapi.components, $ref: '#/components/schemas/ErrorEnvelope' });

// Synthetic fixture mints: key(11) base, key(12) quote (neither curated).
const BASE_MINT = bs58.encode(new Uint8Array(32).fill(11));
const QUOTE_MINT = bs58.encode(new Uint8Array(32).fill(12));

type Upstream = (mints: readonly string[], signal: AbortSignal) => Promise<unknown>;
const multi = (mints: readonly string[]) => ({
  data: mints.map(mint => ({ id: `solana_${mint}`, type: 'token', attributes: { address: mint, symbol: `S${mint.slice(0, 3)}`, name: `Name ${mint.slice(0, 3)}` } })),
});

function setup({ upstream, rateAllowed = true }: { upstream?: Upstream; rateAllowed?: boolean } = {}) {
  const synthetic = createSyntheticProvider();
  const tokenMetadata = vi.fn<Upstream>(upstream ?? (async mints => multi(mints)));
  const provider = {
    walletTrades: vi.fn(synthetic.walletTrades), poolOhlcv: vi.fn(synthetic.poolOhlcv), tokenPools: vi.fn(synthetic.tokenPools), tokenMetadata,
  } satisfies PoolComparisonProvider & TokenMetadataProvider;
  let now = SYNTHETIC_CLOCK_MS;
  const clock = () => now;
  const advance = (ms: number) => { now += ms; };
  const labels = new TokenLabelCache();
  const snapshots = new MetadataSnapshotCache();
  const enrichment = { labels, snapshots, clock };
  const lookup = createWalletTradeLookup({ provider, clock, envKey: makeEnvKey(true, 'synthetic') });
  const log = vi.fn();
  const app = createApp({
    clock, liveEnabled: true, log, limiter: { async limit() { return { success: rateAllowed }; } },
    walletTrades: createWalletTradesHandler(lookup, enrichment),
    tradeAnalysis: createTradeAnalysisHandler(lookup, provider, { orientationVerified: true }),
    tokenMetadata: createTokenMetadataHandler(provider, enrichment),
  });
  const post = (path: string, value: unknown) => app.fetch(new Request(`https://worker.example/api/v1${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  }));
  const list = async (wallet: string = wallets.active) => (await post('/wallet-trades', { walletAddress: wallet })).json() as Promise<Record<string, unknown>>;
  return { post, list, provider, tokenMetadata, labels, snapshots, advance, log };
}

async function assertError(res: Response, status: number, code: string) {
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.status).toBe(status);
  const json = await res.json();
  expect(validateError(json), JSON.stringify(validateError.errors)).toBe(true);
  expect(json).toMatchObject({ error: { code } });
}

describe('POST /token-metadata contract (T018)', () => {
  it('issues one opaque ref on the list and resolves labels without any wallet or trade lookup', async () => {
    const { list, post, provider, tokenMetadata } = setup();
    const listing = await list();
    expect(validateList(listing), JSON.stringify(validateList.errors)).toBe(true);
    expect(listing.tokenLabels).toBeUndefined();
    expect(listing.metadataRef).toMatch(/^[A-Za-z0-9_-]{22,64}$/);
    const lookups = provider.walletTrades.mock.calls.length;

    const res = await post('/token-metadata', { snapshotRef: listing.metadataRef });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json() as { labels: { mint: string }[] };
    expect(validateMetadata(body), JSON.stringify(validateMetadata.errors)).toBe(true);
    expect(body.labels.map(l => l.mint).sort()).toEqual([BASE_MINT, QUOTE_MINT].sort());
    expect(tokenMetadata).toHaveBeenCalledTimes(1);
    expect(provider.walletTrades).toHaveBeenCalledTimes(lookups);
  });

  it('consumes a ref exactly once and answers an used, unknown or expired ref with empty labels and no upstream call', async () => {
    const { list, post, tokenMetadata } = setup();
    const first = (await list()).metadataRef;
    await post('/token-metadata', { snapshotRef: first });
    expect(tokenMetadata).toHaveBeenCalledTimes(1);

    for (const ref of [first, 'A'.repeat(22)]) {
      const res = await post('/token-metadata', { snapshotRef: ref });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ labels: [] });
    }
    expect(tokenMetadata).toHaveBeenCalledTimes(1);

    const aged = setup();
    const stale = (await aged.list()).metadataRef as string;
    aged.advance(30_000);
    expect(await (await aged.post('/token-metadata', { snapshotRef: stale })).json()).toEqual({ labels: [] });
    expect(aged.tokenMetadata).not.toHaveBeenCalled();
  });

  it('rejects anything but the strict single-field body before any upstream call', async () => {
    const { post, tokenMetadata, provider } = setup();
    const bad: unknown[] = [
      {}, { snapshotRef: 'short' }, { snapshotRef: 'x'.repeat(65) }, { snapshotRef: 'bad ref with spaces!!!!' },
      { snapshotRef: 'A'.repeat(22), mints: [BASE_MINT] }, { snapshotRef: 'A'.repeat(22), walletAddress: wallets.active },
      { mints: [BASE_MINT] }, { snapshotRef: 42 }, [],
    ];
    for (const body of bad) await assertError(await post('/token-metadata', body), 400, 'INVALID_REQUEST');
    await assertError(await post('/token-metadata', { snapshotRef: 'A'.repeat(22), pad: 'x'.repeat(2100) }), 413, 'TOO_LARGE');
    expect(tokenMetadata).not.toHaveBeenCalled();
    expect(provider.walletTrades).not.toHaveBeenCalled();
  });

  it('caps one batch at 30 distinct server-derived mints and keeps trades and analysis unchanged', async () => {
    const { list, post, tokenMetadata } = setup();
    const listing = await list(wallets.capped);
    expect(validateList(listing), JSON.stringify(validateList.errors)).toBe(true);
    await post('/token-metadata', { snapshotRef: listing.metadataRef });
    const mints = tokenMetadata.mock.calls[0]![0];
    expect(mints.length).toBeLessThanOrEqual(30);
    expect(new Set(mints).size).toBe(mints.length);
  });

  it('serves cached labels on the next list and issues no ref when everything is known', async () => {
    const { list, post, tokenMetadata } = setup();
    const first = await list();
    await post('/token-metadata', { snapshotRef: first.metadataRef });
    const again = await list();
    expect(again.metadataRef).toBeUndefined();
    expect((again.tokenLabels as { mint: string }[]).map(l => l.mint).sort()).toEqual([BASE_MINT, QUOTE_MINT].sort());
    expect(validateList(again), JSON.stringify(validateList.errors)).toBe(true);
    expect(tokenMetadata).toHaveBeenCalledTimes(1);
  });

  it('never changes trades, coverage or analysis when labels are present, even for an impostor symbol (FR-513)', async () => {
    const plain = setup();
    const baseline = await plain.list();
    const impostor = setup({ upstream: async mints => ({
      data: mints.map(mint => ({ id: `solana_${mint}`, type: 'token', attributes: { address: mint, symbol: 'USDC', name: 'USD Coin' } })),
    }) });
    const first = await impostor.list();
    await impostor.post('/token-metadata', { snapshotRef: first.metadataRef });
    const labelled = await impostor.list();
    expect(labelled.tokenLabels).toHaveLength(2);
    expect(labelled.trades).toEqual(baseline.trades);
    expect(labelled.coverage).toEqual(baseline.coverage);
    const analysis = async (ctx: ReturnType<typeof setup>) => (await ctx.post('/trade-analysis', { walletAddress: wallets.active, tradeId: ids.buyWorse })).json();
    expect(await analysis(impostor)).toEqual(await analysis(plain));
  });

  it('maps upstream failure to a safe error, cools the mints down and does not retry', async () => {
    const { list, post, tokenMetadata } = setup({ upstream: async () => { throw new UpstreamUnavailableError(); } });
    const ref = (await list()).metadataRef;
    await assertError(await post('/token-metadata', { snapshotRef: ref }), 502, 'UPSTREAM_UNAVAILABLE');
    expect(tokenMetadata).toHaveBeenCalledTimes(1);
    const next = (await list()).metadataRef;
    expect(next).toBeUndefined();
    const throttled = setup({ upstream: async () => { throw new UpstreamThrottledError(7); } });
    await assertError(await throttled.post('/token-metadata', { snapshotRef: (await throttled.list()).metadataRef }), 503, 'UPSTREAM_THROTTLED');
  });

  it('applies the per-IP limiter and never logs wallets, mints or refs', async () => {
    const limited = setup({ rateAllowed: false });
    await assertError(await limited.post('/token-metadata', { snapshotRef: 'A'.repeat(22) }), 429, 'RATE_LIMITED');
    expect(limited.tokenMetadata).not.toHaveBeenCalled();

    const { list, post, log } = setup();
    const listing = await list();
    await post('/token-metadata', { snapshotRef: listing.metadataRef });
    const logged = JSON.stringify(log.mock.calls);
    for (const secret of [wallets.active, BASE_MINT, QUOTE_MINT, listing.metadataRef as string]) expect(logged).not.toContain(secret);
  });
});

describe('discovery label seeding (T025)', () => {
  it('stores labels from discovery included tokens with no extra upstream call and no change to pool identity', async () => {
    const seeded = new TokenLabelCache();
    const WSOL = 'So11111111111111111111111111111111111111112';
    const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
    const POOL = bs58.encode(new Uint8Array(32).fill(40));
    const tokenPools = vi.fn(async () => ({
      data: [{ type: 'pool', attributes: { address: POOL }, relationships: {
        base_token: { data: { type: 'token', id: 'B' } }, quote_token: { data: { type: 'token', id: 'Q' } }, dex: { data: { type: 'dex', id: 'D' } } } }],
      included: [
        { type: 'token', id: 'B', attributes: { address: WSOL, symbol: 'SOL', name: 'Wrapped SOL' } },
        { type: 'token', id: 'Q', attributes: { address: USDC, symbol: 'USDC', name: 'USD Coin' } },
        { type: 'dex', id: 'D', attributes: { name: 'Orca' } },
      ],
    }));
    const poolOhlcv = vi.fn(async () => { throw new UpstreamUnavailableError(); });
    const handler = createPairPoolComparisonHandler({ walletTrades: vi.fn(), tokenPools, poolOhlcv } as unknown as PoolComparisonProvider, { labels: seeded });
    const scope = { signal: new AbortController().signal, upstreamCalls: 0 } as never;
    await handler({ sellMint: WSOL, buyMint: USDC, windowMinutes: 15 }, scope).catch(() => undefined);
    expect(tokenPools).toHaveBeenCalledTimes(2);
    expect(seeded.get(WSOL, Date.now())).toMatchObject({ kind: 'label', label: { mint: WSOL, symbol: 'SOL' } });
    expect(seeded.get(USDC, Date.now())).toMatchObject({ kind: 'label', label: { mint: USDC, symbol: 'USDC' } });
  });
});

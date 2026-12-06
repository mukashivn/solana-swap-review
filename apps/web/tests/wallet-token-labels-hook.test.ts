import bs58 from 'bs58';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useWalletReview } from '../src/features/wallet-review/hooks/useWalletReview';
import { ApiError } from '../src/lib/api/errors';
import { getHealth, getTokenMetadata, listWalletTrades, type WalletTrades } from '../src/lib/api/client';
import type { PoolTrade } from '../src/features/wallet-review/types';
import { deferred, flush } from './review-fixtures';

// Same minimal hook harness as pool-comparison-flow.test.tsx: orchestration without a DOM.
const hooks = vi.hoisted(() => {
  type Effect = () => void | (() => void);
  type Slot = { value?: unknown; deps?: readonly unknown[]; effect?: Effect; cleanup?: void | (() => void) };
  let slots: Slot[] = [];
  let effects: Slot[] = [];
  let cursor = 0;
  function slot() { return slots[cursor++] ?? (slots[cursor - 1] = {}); }
  function changed(old: readonly unknown[] | undefined, deps: readonly unknown[]) {
    return !old || old.length !== deps.length || deps.some((dep, i) => !Object.is(dep, old[i]));
  }
  return {
    reset() { for (const s of slots) s.cleanup?.(); slots = []; effects = []; },
    render<T>(hook: () => T) {
      cursor = 0;
      const result = hook();
      for (const s of effects.splice(0)) { s.cleanup?.(); s.cleanup = s.effect?.(); }
      return result;
    },
    useState<T>(initial: T) {
      const s = slot();
      if (!('value' in s)) s.value = initial;
      return [s.value, (next: T | ((previous: T) => T)) => { s.value = typeof next === 'function' ? (next as (previous: T) => T)(s.value as T) : next; }];
    },
    useRef<T>(initial: T) { const s = slot(); return s.value ?? (s.value = { current: initial }); },
    useCallback<T>(callback: T, deps: readonly unknown[]) {
      const s = slot();
      if (changed(s.deps, deps)) { s.deps = deps; s.value = callback; }
      return s.value;
    },
    useEffect(effect: Effect, deps: readonly unknown[]) {
      const s = slot();
      if (changed(s.deps, deps)) { s.deps = deps; s.effect = effect; effects.push(s); }
    },
  };
});
vi.mock('react', () => hooks);
vi.mock('../src/lib/api/client', () => ({
  analyzePoolTrade: vi.fn(), comparePools: vi.fn(), getHealth: vi.fn(), listWalletTrades: vi.fn(), getTokenMetadata: vi.fn(),
}));

const key = (seed: number) => bs58.encode(new Uint8Array(32).fill(seed));
const FOO = key(30);
const BAR = key(31);
const trade = (id: string, sell: string, buy: string): PoolTrade => ({
  id, signature: id, occurredAt: '2026-01-01T00:00:00Z', dex: null, poolAddress: null,
  tokenIn: { mint: sell, amount: '1' }, tokenOut: { mint: buy, amount: '1' }, reportedVolumeUsd: null,
});
const listing = (walletAddress: string, trades: PoolTrade[], extra: Partial<WalletTrades> = {}): WalletTrades => ({
  walletAddress, network: 'solana', trades,
  coverage: { source: 'coingecko_wallet_trades', lookbackDays: 7, asOf: '2026-01-01T00:00:10Z', capped: false, warnings: [] }, ...extra,
});
const REF = 'A'.repeat(22);
const render = () => hooks.render(() => useWalletReview(false));
const label = (mint: string, symbol: string) => ({ mint, symbol, name: null, source: 'provider' as const });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getHealth).mockResolvedValue({ status: 'ok' });
});
afterEach(() => hooks.reset());

it('shows the list first, then patches labels when metadata arrives, without touching trade state', async () => {
  const data = listing('wallet', [trade('a', FOO, BAR)], { metadataRef: REF });
  vi.mocked(listWalletTrades).mockResolvedValue(data);
  const metadata = deferred<Awaited<ReturnType<typeof getTokenMetadata>>>();
  vi.mocked(getTokenMetadata).mockReturnValue(metadata.promise);

  await render().loadWallet('wallet');
  await flush();
  const before = render();
  expect(before.lookup).toEqual({ status: 'success', data });
  expect(before.labels.size).toBe(0);
  expect(getTokenMetadata).toHaveBeenCalledExactlyOnceWith({ snapshotRef: REF }, expect.any(AbortSignal));

  metadata.resolve({ labels: [label(FOO, 'FOO')] });
  await flush();
  const after = render();
  expect(after.labels.get(FOO)).toEqual({ symbol: 'FOO', name: null });
  expect(after.lookup).toEqual({ status: 'success', data });
});

it('uses labels already on the list without any metadata request', async () => {
  vi.mocked(listWalletTrades).mockResolvedValue(listing('wallet', [trade('a', FOO, BAR)], { tokenLabels: [label(FOO, 'FOO'), label(BAR, 'BAR')] }));
  await render().loadWallet('wallet');
  await flush();
  expect(render().labels.size).toBe(2);
  expect(getTokenMetadata).not.toHaveBeenCalled();
});

it('ignores a late response after the wallet changed or was closed (no stale update)', async () => {
  const late = deferred<Awaited<ReturnType<typeof getTokenMetadata>>>();
  vi.mocked(listWalletTrades).mockImplementation(async ({ walletAddress }) =>
    walletAddress === 'first' ? listing('first', [trade('a', FOO, BAR)], { metadataRef: REF }) : listing('second', [trade('b', key(32), key(33))]));
  vi.mocked(getTokenMetadata).mockReturnValue(late.promise);

  await render().loadWallet('first');
  await flush();
  await render().loadWallet('second');
  await flush();
  late.resolve({ labels: [label(FOO, 'STALE')] });
  await flush();
  expect(render().labels.has(FOO)).toBe(false);

  const closing = deferred<Awaited<ReturnType<typeof getTokenMetadata>>>();
  vi.mocked(listWalletTrades).mockResolvedValue(listing('third', [trade('c', FOO, BAR)], { metadataRef: 'B'.repeat(22) }));
  vi.mocked(getTokenMetadata).mockReturnValue(closing.promise);
  await render().loadWallet('third');
  await flush();
  render().closeWallet();
  closing.resolve({ labels: [label(BAR, 'GONE')] });
  await flush();
  expect(render().labels.has(BAR)).toBe(false);
});

it('leaves the list intact and unnamed tokens as they are when metadata fails, with no retry', async () => {
  const data = listing('wallet', [trade('a', FOO, BAR)], { metadataRef: REF });
  vi.mocked(listWalletTrades).mockResolvedValue(data);
  vi.mocked(getTokenMetadata).mockRejectedValue(new ApiError('UPSTREAM_UNAVAILABLE', 'down'));
  await render().loadWallet('wallet');
  await flush();
  expect(render().lookup).toEqual({ status: 'success', data });
  expect(render().labels.size).toBe(0);
  expect(getTokenMetadata).toHaveBeenCalledTimes(1);
});

it('does not request the same mint set again on refresh within five minutes', async () => {
  vi.mocked(listWalletTrades).mockResolvedValue(listing('wallet', [trade('a', FOO, BAR)], { metadataRef: REF }));
  vi.mocked(getTokenMetadata).mockRejectedValue(new ApiError('UPSTREAM_UNAVAILABLE', 'down'));
  await render().loadWallet('wallet');
  await flush();
  vi.mocked(listWalletTrades).mockResolvedValue(listing('wallet', [trade('a', FOO, BAR)], { metadataRef: 'C'.repeat(22) }));
  await render().loadWallet('wallet', true);
  await flush();
  expect(getTokenMetadata).toHaveBeenCalledTimes(1);
});

it('makes one request for more than 30 cold mints and names only what the server returns', async () => {
  const trades = Array.from({ length: 40 }, (_, i) => trade(`t${i}`, key(100 + i), key(150 + i)));
  vi.mocked(listWalletTrades).mockResolvedValue(listing('wallet', trades, { metadataRef: REF }));
  vi.mocked(getTokenMetadata).mockResolvedValue({ labels: [label(key(100), 'ONE')] });
  await render().loadWallet('wallet');
  await flush();
  expect(getTokenMetadata).toHaveBeenCalledTimes(1);
  expect([...render().labels.keys()]).toEqual([key(100)]);
});

it('reuses tab-memory labels when the wallet is refreshed and requests nothing for known mints', async () => {
  vi.mocked(listWalletTrades).mockResolvedValue(listing('wallet', [trade('a', FOO, BAR)], { metadataRef: REF }));
  vi.mocked(getTokenMetadata).mockResolvedValue({ labels: [label(FOO, 'FOO'), label(BAR, 'BAR')] });
  await render().loadWallet('wallet');
  await flush();
  vi.mocked(listWalletTrades).mockResolvedValue(listing('wallet', [trade('a', FOO, BAR)], { metadataRef: 'D'.repeat(22) }));
  await render().loadWallet('wallet', true);
  await flush();
  expect(getTokenMetadata).toHaveBeenCalledTimes(1);
  expect(render().labels.size).toBe(2);
});

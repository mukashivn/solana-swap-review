import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useWalletReview } from '../src/features/wallet-review/hooks/useWalletReview';
import { ApiError } from '../src/lib/api/errors';
import { analyzePoolTrade, comparePools, getHealth, listWalletTrades, type PoolComparisonV2, type WalletTrades } from '../src/lib/api/client';
import { available, deferred, flush, row } from './review-fixtures';

// Exercise hook orchestration without a DOM dependency. Browser tests exercise React effects and UI.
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
  function run({ effect }: Slot) { return effect?.(); }
  return {
    reset() { for (const s of slots) s.cleanup?.(); slots = []; effects = []; },
    render<T>(hook: () => T) {
      cursor = 0;
      const result = hook();
      for (const s of effects.splice(0)) { s.cleanup?.(); s.cleanup = run(s); }
      return result;
    },
    replayEffects() {
      for (const s of slots) s.cleanup?.();
      for (const s of slots) s.cleanup = run(s);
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
vi.mock('../src/lib/api/client', () => ({ analyzePoolTrade: vi.fn(), comparePools: vi.fn(), getHealth: vi.fn(), listWalletTrades: vi.fn() }));

const first = row('a');
const second = row('b');
const wallet = (walletAddress: string): WalletTrades => ({ walletAddress, network: 'solana', trades: [first, second],
  coverage: { source: 'coingecko_wallet_trades', lookbackDays: 7, asOf: first.occurredAt, capped: false, warnings: [] } });
const result = (reason: 'NO_PEER_POOL' | 'PEER_DATA_UNAVAILABLE' = 'NO_PEER_POOL'): PoolComparisonV2 => ({
  trade: first, comparison: { status: 'unavailable', reason },
});
const render = () => hooks.render(() => useWalletReview(false));
async function selectFirst() {
  render().selectTrade(first);
  await flush();
  return render();
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getHealth).mockResolvedValue({ status: 'ok', features: { poolComparison: true } });
  vi.mocked(listWalletTrades).mockImplementation(async ({ walletAddress }) => wallet(walletAddress));
  vi.mocked(analyzePoolTrade).mockImplementation(async ({ tradeId }) => available(tradeId === first.id ? first : second));
});

afterEach(() => hooks.reset());

it('reads health once even if mount effects restart, and sends no comparison before explicit click', async () => {
  const initialHealth = deferred<Awaited<ReturnType<typeof getHealth>>>();
  vi.mocked(getHealth).mockReturnValue(initialHealth.promise);
  render();
  hooks.replayEffects();
  initialHealth.resolve({ status: 'ok', features: { poolComparison: true } });
  await flush();
  await render().loadWallet('wallet');
  const view = await selectFirst();
  expect(getHealth).toHaveBeenCalledOnce();
  expect(view.poolComparisonEnabled).toBe(true);
  expect(view.comparison.status).toBe('idle');
  expect(comparePools).not.toHaveBeenCalled();
  vi.mocked(comparePools).mockResolvedValue(result());
  view.compareSelectedTrade();
  view.compareSelectedTrade();
  await flush();
  expect(comparePools).toHaveBeenCalledExactlyOnceWith({ walletAddress: 'wallet', tradeId: first.id }, expect.any(AbortSignal));
  expect(render().comparison).toEqual({ status: 'success', data: result() });
});

it.each(['absent flag', 'failed health', 'malformed health', 'missing benchmark'] as const)('sends no comparison for %s', async condition => {
  if (condition === 'absent flag') vi.mocked(getHealth).mockResolvedValue({ status: 'ok' });
  if (condition === 'failed health') vi.mocked(getHealth).mockRejectedValue(new Error('offline'));
  if (condition === 'malformed health') vi.mocked(getHealth).mockResolvedValue(null!);
  if (condition === 'missing benchmark') vi.mocked(analyzePoolTrade).mockResolvedValue({
    trade: first, analysis: { status: 'unavailable', reason: 'MARKET_DATA_UNAVAILABLE' },
  });
  await render().loadWallet('wallet');
  const view = await selectFirst();
  expect(view.poolComparisonEnabled).toBe(condition === 'missing benchmark');
  expect(view.detail.status).toBe('success');
  view.compareSelectedTrade();
  await flush();
  expect(comparePools).not.toHaveBeenCalled();
});

it('restores a reusable result on returning to its trade without a new request', async () => {
  vi.mocked(comparePools).mockResolvedValue(result());
  await render().loadWallet('wallet');
  (await selectFirst()).compareSelectedTrade();
  await flush();
  render().selectTrade(second);
  await flush();
  expect(render().comparison.status).toBe('idle');
  expect((await selectFirst()).comparison).toEqual({ status: 'success', data: result() });
  expect(comparePools).toHaveBeenCalledOnce();
});

it.each(['trade', 'wallet', 'search', 'refresh'] as const)('aborts and discards late comparison after %s changes', async change => {
  const late = deferred<PoolComparisonV2>();
  vi.mocked(comparePools).mockReturnValue(late.promise);
  await render().loadWallet('wallet');
  (await selectFirst()).compareSelectedTrade();
  await flush();
  const signal = vi.mocked(comparePools).mock.calls[0][1]!;
  const view = render();
  expect(view.comparison.status).toBe('loading');
  if (change === 'trade') view.selectTrade(second);
  if (change === 'wallet') view.closeWallet();
  if (change === 'search') await view.loadWallet('different-wallet');
  if (change === 'refresh') await view.loadWallet('wallet', true);
  expect(signal.aborted).toBe(true);
  late.resolve(result());
  await flush();
  expect(render().comparison.status).toBe('idle');
  if (change === 'wallet') await render().loadWallet('wallet');
  expect((await selectFirst()).comparison.status).toBe('idle');
});

it('keeps benchmark and review intact while retrying temporary peer and rate-limit failures explicitly', async () => {
  const limited = new ApiError('RATE_LIMITED', 'Try later.', { retryAfterSeconds: 30 });
  vi.mocked(comparePools).mockResolvedValueOnce(result('PEER_DATA_UNAVAILABLE')).mockRejectedValueOnce(limited).mockResolvedValueOnce(result());
  await render().loadWallet('wallet');
  const selected = await selectFirst();
  selected.reviewTrades();
  await flush();
  expect(comparePools).not.toHaveBeenCalled();
  const { detail, snapshot } = render();
  expect(snapshot?.status).toBe('complete');
  selected.compareSelectedTrade();
  await flush();
  expect(render().comparison).toEqual({ status: 'success', data: result('PEER_DATA_UNAVAILABLE') });
  render().selectTrade(second);
  await flush();
  expect((await selectFirst()).comparison.status).toBe('idle');
  expect(comparePools).toHaveBeenCalledOnce();
  render().compareSelectedTrade();
  await flush();
  expect(render().comparison).toEqual({ status: 'error', error: limited });
  expect(comparePools).toHaveBeenCalledTimes(2);
  render().compareSelectedTrade();
  await flush();
  expect(render().comparison).toEqual({ status: 'success', data: result() });
  expect(render().detail).toEqual(detail);
  expect(render().snapshot).toBe(snapshot);
  expect(comparePools).toHaveBeenCalledTimes(3);
});


it('keeps an offline comparison scoped and does not offer an in-hook retry', async () => {
  const offline = new ApiError('SERVICE_UNAVAILABLE', 'Offline.');
  vi.mocked(comparePools).mockRejectedValue(offline);
  await render().loadWallet('wallet');
  const view = await selectFirst();
  view.compareSelectedTrade();
  await flush();
  const settled = render();
  expect(settled.comparison).toEqual({ status: 'error', error: offline });
  expect(settled.detail).toBe(view.detail);
  settled.compareSelectedTrade();
  await flush();
  expect(comparePools).toHaveBeenCalledOnce();
});

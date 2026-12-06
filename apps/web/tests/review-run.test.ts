import { afterEach, expect, it, vi } from 'vitest';
import { AnalysisCoordinator } from '../src/features/wallet-review/hooks/analysisCoordinator';
import { legOutcomeState, retryFailedReview, startReview } from '../src/features/wallet-review/hooks/reviewRun';
import { ApiError, type ApiErrorCode } from '../src/lib/api/errors';
import type { AnalysisResult } from '../src/features/wallet-review/types';
import { available, deferred, flush, row } from './review-fixtures';

afterEach(() => vi.useRealTimers());
it.each(['RATE_LIMITED','UPSTREAM_THROTTLED','MARKET_DATA_UNAVAILABLE','UPSTREAM_UNAVAILABLE','SERVICE_UNAVAILABLE'] as const)('stops on %s before dispatching more, but drains its sibling', async (code) => {
  const a = deferred<AnalysisResult>(), b = deferred<AnalysisResult>();
  const transport = vi.fn((id: string) => id === 'a' ? a.promise : b.promise);
  const c = new AnalysisCoordinator(transport, new Map()); const emit = vi.fn();
  startReview(c, ['a','b','c','d','e'].map(id => row(id)), emit); await flush();
  if (code === 'MARKET_DATA_UNAVAILABLE') a.resolve({ trade: row('a'), analysis: {status:'unavailable', reason:code} });
  else a.reject(new ApiError(code, 'temporary', {retryAfterSeconds: 4}));
  await flush(); expect(transport).toHaveBeenCalledTimes(2);
  b.resolve(available(row('b'))); await flush();
  expect(emit.mock.lastCall?.[0]).toMatchObject({ status:'partial', stop:{code} });
  expect(emit.mock.lastCall?.[0].rows.map((entry: { outcome: { type: string } }) => entry.outcome.type)).toEqual([
    code === 'MARKET_DATA_UNAVAILABLE' ? 'result' : 'error','result','skipped','skipped','skipped']);
});
it('counts cached results again on a repeat run and keeps stale trades row-local', async () => {
  const transport = vi.fn(async (id: string) => { if (id === 'a') throw new ApiError('TRADE_NOT_FOUND' as ApiErrorCode, 'stale'); return available(row(id)); });
  const c = new AnalysisCoordinator(transport, new Map()); const emit = vi.fn();
  const rows = ['a','b','c','d','e','f'].map(id => row(id));
  startReview(c, rows, emit); await flush(); await flush(); expect(transport).toHaveBeenCalledTimes(5);
  expect(emit.mock.lastCall?.[0]).toMatchObject({status:'partial', analysed:4});
  startReview(c, rows, emit); await flush(); expect(transport).toHaveBeenCalledTimes(6);
  expect(emit.mock.lastCall?.[0]).toMatchObject({status:'partial', analysed:4});
  expect(emit.mock.lastCall?.[0].rows.map((entry: { trade: {id: string} }) => entry.trade.id)).toEqual(['a','b','c','d','e']);
});
it('keeps settled results at the exact deadline and ignores cancelled generations and late work', async () => {
  vi.useFakeTimers({toFake:['performance','setTimeout','clearTimeout']});
  const later = deferred<AnalysisResult>();
  const c = new AnalysisCoordinator(id => id === 'a' ? Promise.resolve(available(row(id))) : later.promise, new Map());
  const emit = vi.fn(); startReview(c, ['a','b','c','d'].map(id => row(id)), emit); await flush();
  await vi.advanceTimersByTimeAsync(24_999); expect(emit.mock.lastCall?.[0].status).toBe('running');
  await vi.advanceTimersByTimeAsync(1); expect(emit.mock.lastCall?.[0]).toMatchObject({status:'partial', analysed:1});
  expect(emit.mock.lastCall?.[0].rows.map((entry: { outcome: { type: string } }) => entry.outcome.type)).toEqual(['result','timed-out','timed-out','timed-out']);
  const run = startReview(c, [row('b')], emit); run.cancel(); c.close(); const calls = emit.mock.calls.length;
  later.resolve(available(row('b'))); await vi.advanceTimersByTimeAsync(30_000); expect(emit).toHaveBeenCalledTimes(calls);
});

it('ignores a second start while running and attaches to an already pending detail', async () => {
  const pending = deferred<AnalysisResult>();
  const fetch = vi.fn(() => pending.promise);
  const c = new AnalysisCoordinator(fetch, new Map());
  const detail = vi.fn(); c.subscribe('a','detail',detail); await flush();
  const emit = vi.fn();
  const first = startReview(c, [row('a')], emit);
  expect(startReview(c, [row('b')], emit)).toBe(first);
  pending.resolve(available(row('a'))); await flush();
  expect(fetch).toHaveBeenCalledOnce(); expect(detail).toHaveBeenCalledOnce();
  expect(emit.mock.lastCall?.[0]).toMatchObject({status:'complete',analysed:1});
});

it('stops queued review work when an unsampled detail observes a rate limit', async () => {
  const a = deferred<AnalysisResult>(), b = deferred<AnalysisResult>(), x = deferred<AnalysisResult>();
  const transport = vi.fn((id: string) => ({a,b,x}[id as 'a'|'b'|'x']?.promise ?? Promise.resolve(available(row(id)))));
  const c = new AnalysisCoordinator(transport, new Map()); const emit = vi.fn();
  startReview(c, ['a','b','c'].map(id => row(id)), emit); await flush();
  c.subscribe('x','detail',vi.fn());
  a.resolve(available(row('a'))); await flush();
  x.reject(new ApiError('RATE_LIMITED','temporary')); await flush();
  b.resolve(available(row('b'))); await flush();
  expect(transport.mock.calls.map(([id]) => id)).toEqual(['a','b','x']);
  expect(emit.mock.lastCall?.[0]).toMatchObject({status:'partial',analysed:2,stop:{code:'RATE_LIMITED'}});
});

it.each([true,false])('after deadline with a delayed timer, only a live detail consumer may accept the result (%s)', async sharedDetail => {
  const time = vi.spyOn(performance, 'now').mockReturnValue(0);
  try {
    const pending = deferred<AnalysisResult>(); const cache = new Map<string,AnalysisResult>();
    const badge = vi.fn(), detail = vi.fn(), emit = vi.fn();
    const c = new AnalysisCoordinator(() => pending.promise, cache, badge);
    startReview(c, [row('a')], emit); await flush();
    if (sharedDetail) c.subscribe('a','detail',detail);
    time.mockReturnValue(25_001);
    pending.resolve(available(row('a'))); await flush();
    expect(emit.mock.lastCall?.[0]).toMatchObject({status:'partial', analysed:0, timedOut:true});
    expect(cache.has('a')).toBe(sharedDetail);
    expect(badge).toHaveBeenCalledTimes(Number(sharedDetail));
    expect(detail).toHaveBeenCalledTimes(Number(sharedDetail));
  } finally { time.mockRestore(); }
});

it('uses one acceptance decision when the clock crosses the deadline during publication', async () => {
  const time = vi.spyOn(performance, 'now').mockReturnValue(0);
  try {
    const pending = deferred<AnalysisResult>(); const cache = new Map<string, AnalysisResult>();
    const c = new AnalysisCoordinator(() => pending.promise, cache, () => { time.mockReturnValue(25_000); });
    const emit = vi.fn(); startReview(c, [row('a')], emit); await flush();
    time.mockReturnValue(24_999); pending.resolve(available(row('a'))); await flush();
    expect(cache.has('a')).toBe(true);
    expect(emit.mock.lastCall?.[0]).toMatchObject({status:'complete',analysed:1,timedOut:false});
  } finally { time.mockRestore(); }
});

it('maps per-leg states cleanly and retries only failed/skipped legs after Retry-After', async () => {
  let attempt = 0;
  const transport = vi.fn(async (id: string) => {
    attempt++;
    if (id === 'b' && attempt <= 2) throw new ApiError('RATE_LIMITED', 'slow down', { retryAfterSeconds: 15 });
    return available(row(id));
  });
  const c = new AnalysisCoordinator(transport, new Map());
  const emit = vi.fn();
  startReview(c, ['a', 'b', 'c'].map(id => row(id)), emit);
  await flush();
  await flush();
  const snap = emit.mock.lastCall?.[0];
  expect(snap.status).toBe('partial');
  expect(snap.rows.map((r: { outcome: Parameters<typeof legOutcomeState>[0] }) => legOutcomeState(r.outcome))).toEqual(['analysed', 'failed', 'skipped']);
  expect(snap.retryAfterUntil).toBeGreaterThan(Date.now());
  // Blocked during Retry-After cooldown
  expect(retryFailedReview(c, snap, emit, snap.retryAfterUntil - 1)).toBeNull();
  // Allowed once cooldown expires; only retries b & c, not already-analysed a
  expect(retryFailedReview(c, snap, emit, snap.retryAfterUntil)).not.toBeNull();
  await flush();
  await flush();
  const settled = emit.mock.lastCall?.[0];
  expect(settled.status).toBe('complete');
  expect(transport.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'b', 'c']);
});

it('honors Retry-After cooldown on UPSTREAM_THROTTLED in batch review', async () => {
  let attempt = 0;
  const transport = vi.fn(async (id: string) => {
    attempt++;
    if (id === 'a' && attempt === 1) throw new ApiError('UPSTREAM_THROTTLED', 'busy', { retryAfterSeconds: 12 });
    return available(row(id));
  });
  const c = new AnalysisCoordinator(transport, new Map());
  const emit = vi.fn();
  startReview(c, ['a', 'b'].map(id => row(id)), emit);
  await flush();
  await flush();
  const snap = emit.mock.lastCall?.[0];
  expect(snap.status).toBe('partial');
  expect(snap.stop).toEqual({ code: 'UPSTREAM_THROTTLED', retryAfterSeconds: 12 });
  expect(snap.retryAfterUntil).toBeGreaterThan(Date.now());
  expect(retryFailedReview(c, snap, emit, snap.retryAfterUntil - 1)).toBeNull();
  expect(retryFailedReview(c, snap, emit, snap.retryAfterUntil)).not.toBeNull();
  await flush();
  await flush();
  expect(emit.mock.lastCall?.[0].status).toBe('complete');
});

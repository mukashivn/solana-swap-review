import { expect, it, vi } from 'vitest';
import type { AnalysisResult } from '../src/features/wallet-review/types';
import { AnalysisCoordinator } from '../src/features/wallet-review/hooks/analysisCoordinator';
import { available, deferred, flush, row } from './review-fixtures';

it('coalesces consumers, prioritizes detail, and never exceeds two transports', async () => {
  const requests = ['a','b','c','d'].map(() => deferred<AnalysisResult>());
  let n = 0;
  const fetch = vi.fn((_id: string, _signal: AbortSignal) => requests[n++].promise);
  const c = new AnalysisCoordinator(fetch, new Map());
  const detail = vi.fn(), review = vi.fn();
  const a = c.subscribe('a','detail', detail); c.subscribe('a','review', review);
  c.subscribe('b','review', review); c.subscribe('c','review', review); c.subscribe('d','detail', detail);
  await flush(); expect(fetch.mock.calls.map(([id]) => id)).toEqual(['a','d']);
  a.detach(); expect(fetch.mock.calls[0][1].aborted).toBe(false);
  c.subscribe('c','detail', detail);
  requests[0].resolve(available(row('a'))); await flush();
  expect(review).toHaveBeenCalledOnce(); expect(detail).not.toHaveBeenCalled();
  expect(fetch.mock.calls.map(([id]) => id)).toEqual(['a','d','c']);
  const cached = vi.fn(); c.subscribe('a','review', cached); await flush(); expect(cached).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledTimes(3);
  c.close(); expect(fetch.mock.calls[2][1].aborted).toBe(true);
  requests[2].resolve(available(row('c'))); await flush(); expect(detail).not.toHaveBeenCalled();
});
it('last subscriber aborts; a transient outcome is not reusable', async () => {
  const pending = deferred<AnalysisResult>(); const fetch = vi.fn().mockReturnValueOnce(pending.promise)
    .mockResolvedValue({trade: row('a'), analysis: {status:'unavailable', reason:'MARKET_DATA_UNAVAILABLE'}});
  const c = new AnalysisCoordinator(fetch, new Map()); const listen = vi.fn();
  const a = c.subscribe('a','detail',listen); await flush(); a.detach();
  expect(fetch.mock.calls[0][1].aborted).toBe(true);
  pending.resolve(available(row('a'))); await flush(); expect(listen).not.toHaveBeenCalled();
  c.subscribe('a','review',listen); await flush(); c.subscribe('a','review',listen); await flush();
  expect(fetch).toHaveBeenCalledTimes(3); expect(listen).toHaveBeenCalledTimes(2);
});

type Comparison = Awaited<ReturnType<typeof import('../src/lib/api/client').comparePools>>;
const noPeer = (id: string): Comparison => ({ trade: row(id), comparison: { status: 'unavailable', reason: 'NO_PEER_POOL' } });

it('shares slots and detail priority without coalescing comparison and analysis for the same row', async () => {
  const first = deferred<AnalysisResult>();
  const second = deferred<AnalysisResult>();
  const compare = deferred<Comparison>();
  const starts: string[] = [];
  const transport = vi.fn((id: string) => {
    starts.push(`analysis:${id}`);
    return id === 'a' ? first.promise : second.promise;
  });
  const comparisonTransport = vi.fn((id: string) => { starts.push(`comparison:${id}`); return compare.promise; });
  const c = new AnalysisCoordinator(transport, new Map(), undefined, { generation: 1, transport: comparisonTransport });
  const analysis = vi.fn(), review = vi.fn(), comparison = vi.fn();
  c.observe(review);
  c.subscribe('a', 'detail', analysis);
  c.subscribe('b', 'review', vi.fn());
  c.subscribe('c', 'review', vi.fn());
  await flush();
  c.subscribeComparison('a', comparison);
  c.subscribeComparison('a', comparison);
  await flush();
  expect(starts).toEqual(['analysis:a', 'analysis:b']);

  first.resolve(available(row('a')));
  await flush();
  expect(starts).toEqual(['analysis:a', 'analysis:b', 'comparison:a']);
  expect(analysis).toHaveBeenCalledOnce();
  expect(comparison).not.toHaveBeenCalled();
  compare.resolve(noPeer('a'));
  await flush();
  expect(comparison).toHaveBeenCalledTimes(2);
  expect(comparison).toHaveBeenCalledWith({ type: 'result', data: noPeer('a') });
  expect(review).toHaveBeenCalledExactlyOnceWith({ type: 'result', data: available(row('a')) });
  expect(starts).toEqual(['analysis:a', 'analysis:b', 'comparison:a', 'analysis:c']);
  expect(c.getComparison('a')).toEqual(noPeer('a'));
  const cached = vi.fn();
  c.subscribeComparison('a', cached);
  await flush();
  expect(cached).toHaveBeenCalledExactlyOnceWith({ type: 'result', data: noPeer('a') });
  expect(comparisonTransport).toHaveBeenCalledOnce();
  c.close();
});

it('discards a comparison that resolves after its last consumer detaches', async () => {
  const late = deferred<Comparison>();
  const transport = vi.fn((_id: string, _signal: AbortSignal) => late.promise);
  const c = new AnalysisCoordinator(vi.fn(), new Map(), undefined, { generation: 1, transport });
  const settle = vi.fn();
  const subscription = c.subscribeComparison('a', settle);
  await flush();
  subscription.detach();
  expect(transport.mock.calls[0][1].aborted).toBe(true);
  late.resolve(noPeer('a'));
  await flush();
  expect(settle).not.toHaveBeenCalled();
  expect(c.getComparison('a')).toBeUndefined();
});

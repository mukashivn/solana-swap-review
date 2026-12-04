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

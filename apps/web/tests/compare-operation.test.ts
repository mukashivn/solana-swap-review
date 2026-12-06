import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PairComparisonRequest, PairComparisonResult } from '../src/lib/api/client';
import { ApiError } from '../src/lib/api/errors';
import { useCompareOperation } from '../src/features/compare-pools/hooks/useCompareOperation';
import { deferred, flush } from './review-fixtures';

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
      return [s.value, (next: T | ((prev: T) => T)) => {
        s.value = typeof next === 'function' ? (next as (prev: T) => T)(s.value as T) : next;
      }];
    },
    useRef<T>(initial: T) { const s = slot(); return s.value ?? (s.value = { current: initial }); },
    useCallback<T>(cb: T, deps: readonly unknown[]) {
      const s = slot();
      if (changed(s.deps, deps)) { s.deps = deps; s.value = cb; }
      return s.value;
    },
    useEffect(effect: Effect, deps: readonly unknown[]) {
      const s = slot();
      if (changed(s.deps, deps)) { s.deps = deps; s.effect = effect; effects.push(s); }
    },
  };
});
vi.mock('react', () => hooks);

const SOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';

const inputA: PairComparisonRequest = { sellMint: SOL, buyMint: USDC, windowMinutes: 15 };
const inputB: PairComparisonRequest = { sellMint: JUP, buyMint: USDC, windowMinutes: 60 };

function makeResult(input: PairComparisonRequest, commonMinutes: number): PairComparisonResult {
  return {
    status: 'insufficient_data',
    methodology: 'pair_minute_lead_v1',
    sellMint: input.sellMint,
    buyMint: input.buyMint,
    priceUnit: 'buy_per_sell',
    windowStart: '2026-01-01T00:00:00.000Z',
    windowEnd: '2026-01-01T00:15:00.000Z',
    requestedMinutes: input.windowMinutes,
    commonMinutes,
    tieMinutes: 0,
    minimumCommonMinutes: input.windowMinutes === 15 ? 8 : 30,
    poolsChecked: 0,
    poolsCompared: 0,
    poolsFailed: 0,
    ranked: false,
    insufficientReason: 'NO_POOLS',
    notCompared: [],
    discovery: { sides: [{ side: 'sell', status: 'success', rowsSearched: 3 }], uniqueMatches: 2 },
    latestSharedMinute: null,
    singlePoolClose: null,
    pools: [],
  };
}

let transport: ReturnType<typeof vi.fn<(req: PairComparisonRequest, signal: AbortSignal) => Promise<PairComparisonResult>>>;
const render = () => hooks.render(() => useCompareOperation(transport));

beforeEach(() => {
  transport = vi.fn();
});

afterEach(() => hooks.reset());

it('(a) pair/direction/window changed mid-flight without resubmitting drops old response and stays idle', async () => {
  const pending = deferred<PairComparisonResult>();
  transport.mockReturnValueOnce(pending.promise);

  render().submit(inputA);
  expect(render().state.status).toBe('loading');
  const signal = transport.mock.calls[0]![1];

  render().invalidateOnInputChange();
  expect(signal.aborted).toBe(true);
  expect(render().state).toEqual({ status: 'idle' });
  expect(render().promptResubmit).toBe(true);

  pending.resolve(makeResult(inputA, 12));
  await flush();
  expect(render().state).toEqual({ status: 'idle' });
});

it('(a2) changed mid-flight then resubmitted shows only new response', async () => {
  const first = deferred<PairComparisonResult>();
  const second = deferred<PairComparisonResult>();
  transport.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

  render().submit(inputA);
  render().invalidateOnInputChange();
  render().submit(inputB);
  expect(render().state).toMatchObject({ status: 'loading', input: inputB });

  second.resolve(makeResult(inputB, 42));
  await flush();
  expect(render().state).toMatchObject({ status: 'success', result: { buyMint: inputB.buyMint, commonMinutes: 42 } });

  first.resolve(makeResult(inputA, 9));
  await flush();
  expect(render().state).toMatchObject({ status: 'success', result: { buyMint: inputB.buyMint, commonMinutes: 42 } });
});

it('(b) same input submitted twice with out-of-order resolution renders only the second submission', async () => {
  const first = deferred<PairComparisonResult>();
  const second = deferred<PairComparisonResult>();
  transport.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

  render().submit(inputA);
  const firstSignal = transport.mock.calls[0]![1];
  render().submit(inputA);
  expect(firstSignal.aborted).toBe(true);

  second.resolve(makeResult(inputA, 14));
  await flush();
  expect(render().state).toMatchObject({ status: 'success', result: { commonMinutes: 14 } });

  first.resolve(makeResult(inputA, 5));
  await flush();
  expect(render().state).toMatchObject({ status: 'success', result: { commonMinutes: 14 } });
});

it('(c) editing input after success hides result and prompts resubmission', async () => {
  transport.mockResolvedValueOnce(makeResult(inputA, 12));
  render().submit(inputA);
  await flush();
  expect(render().state.status).toBe('success');

  render().invalidateOnInputChange();
  expect(render().state).toEqual({ status: 'idle' });
  expect(render().promptResubmit).toBe(true);
});

it('(d) retry re-sends identical stored input with a new submissionId', async () => {
  const err = new ApiError('UPSTREAM_UNAVAILABLE', 'Down');
  transport.mockRejectedValueOnce(err).mockResolvedValueOnce(makeResult(inputA, 11));

  render().submit(inputA);
  await flush();
  const errored = render().state;
  expect(errored.status).toBe('error');
  const firstId = errored.status === 'error' ? errored.submissionId : -1;

  render().retry();
  await flush();
  expect(transport).toHaveBeenCalledTimes(2);
  expect(transport.mock.calls[1]![0]).toEqual(inputA);
  const settled = render().state;
  expect(settled.status).toBe('success');
  if (settled.status === 'success') {
    expect(settled.submissionId).toBeGreaterThan(firstId);
  }
});

it.each(['RATE_LIMITED', 'UPSTREAM_THROTTLED'] as const)('(e) enforces Retry-After cooldown on %s before allowing retry', async (code) => {
  const time = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
  try {
    const throttled = new ApiError(code, 'Busy', { retryAfterSeconds: 10 });
    transport.mockRejectedValueOnce(throttled).mockResolvedValueOnce(makeResult(inputA, 12));

    render().submit(inputA);
    await flush();
    const errored = render().state;
    expect(errored).toMatchObject({ status: 'error', error: throttled, retryAfterUntil: 1_010_000 });

    // Before Retry-After elapses, retry() is ignored
    time.mockReturnValue(1_009_999);
    render().retry();
    expect(transport).toHaveBeenCalledTimes(1);

    // Once Retry-After elapses, retry() repeats identical input
    time.mockReturnValue(1_010_000);
    render().retry();
    await flush();
    expect(transport).toHaveBeenCalledTimes(2);
    expect(render().state.status).toBe('success');
  } finally {
    time.mockRestore();
  }
});

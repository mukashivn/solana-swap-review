import { describe, expect, it } from 'vitest';
import { TradeBudget } from '../../src/providers/tradeBudget';
import { UpstreamThrottledError, UpstreamUnavailableError } from '../../src/providers/types';

function setup(initialMs = 0) {
  let nowMs = initialMs;
  return { budget: new TradeBudget(() => nowMs), time: (ms: number) => { nowMs = ms; } };
}

describe('pair read budget', () => {
  it('counts starts, not successful results, and limits each read kind per request', () => {
    const { budget } = setup();
    const request = budget.startRequest();
    for (const [kind, limit] of [['discovery', 2], ['history', 3], ['trades', 3]] as const) {
      for (let i = 0; i < limit; i++) {
        expect(request.tryStart(kind)).toBe(true);
        request.observeError(new UpstreamUnavailableError());
      }
      expect(request.tryStart(kind)).toBe(false);
    }
    expect(request.upstreamCalls).toBe(8);
  });

  it('bounds 40 overlapping comparisons across a wall-clock minute boundary without queued work', async () => {
    const { budget, time } = setup(59_999);
    let dispatches = 0;
    let finishReads!: () => void;
    const inFlight = new Promise<void>((resolve) => { finishReads = resolve; });
    async function compare() {
      const request = budget.startRequest();
      if (request.tryStart('trades')) {
        dispatches++;
        await inFlight;
      }
      return request.upstreamCalls;
    }
    const beforeBoundary = Array.from({ length: 20 }, compare);
    time(60_000);
    const afterBoundary = Array.from({ length: 20 }, compare);
    expect(dispatches).toBe(30);
    expect(await Promise.all(afterBoundary.slice(10))).toEqual(Array(10).fill(0));
    time(119_998);
    expect(budget.startRequest().tryStart('trades')).toBe(false);
    time(119_999);
    expect(budget.startRequest().tryStart('trades')).toBe(true);
    finishReads();
    expect((await Promise.all([...beforeBoundary, ...afterBoundary])).reduce((a, b) => a + b)).toBe(30);
    expect(dispatches).toBe(30);
  });

  it.each(['discovery', 'history', 'trades'] as const)('latches trades and pauses the isolate after a %s 429', (kind) => {
    const { budget, time } = setup();
    const source = budget.startRequest();
    const sibling = budget.startRequest();
    expect(source.tryStart(kind)).toBe(true);
    source.observeError(new UpstreamThrottledError(90));
    expect(source.tryStart('trades')).toBe(false);
    expect(sibling.tryStart('trades')).toBe(false);
    expect(source.upstreamCalls).toBe(1);
    expect(sibling.tryStart('history')).toBe(true);
    time(89_999);
    expect(budget.startRequest().tryStart('trades')).toBe(false);
    time(90_000);
    expect(budget.startRequest().tryStart('trades')).toBe(true);
  });

  it.each([undefined, 10, -5, Number.NaN, Number.POSITIVE_INFINITY])('enforces the 60-second minimum for Retry-After %s', (retryAfter) => {
    const { budget, time } = setup();
    budget.startRequest().recordThrottle(retryAfter);
    time(59_999);
    expect(budget.startRequest().tryStart('trades')).toBe(false);
    time(60_000);
    expect(budget.startRequest().tryStart('trades')).toBe(true);
  });

  it('does not shorten a longer isolate cooldown after another 429', () => {
    const { budget, time } = setup();
    budget.startRequest().recordThrottle(90);
    time(5_000);
    budget.startRequest().recordThrottle(10);
    time(89_999);
    expect(budget.startRequest().tryStart('trades')).toBe(false);
    time(90_000);
    expect(budget.startRequest().tryStart('trades')).toBe(true);
  });

  it('stops verification at deadline equality but allows history inside the comparison deadline', () => {
    const { budget, time } = setup(1_500);
    const request = budget.startRequest(1_000);
    expect(request.verificationDeadlineMs).toBe(7_000);
    time(6_999);
    expect(request.tryStart('trades')).toBe(true);
    time(7_000);
    expect(request.tryStart('trades')).toBe(false);
    expect(request.tryStart('history')).toBe(true);
    time(11_000);
    expect(request.tryStart('history')).toBe(false);
  });
});

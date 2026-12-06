import { describe, expect, it } from 'vitest';
import { mapLimit } from '../../src/domain/concurrency';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('mapLimit', () => {
  it('returns empty array for empty input', async () => {
    await expect(mapLimit([], 2, async (item: number) => item * 2)).resolves.toEqual([]);
  });

  it('caps concurrent in-flight callbacks at limit and preserves input order', async () => {
    const items = [0, 1, 2, 3, 4];
    const gates = items.map(() => deferred<string>());
    let inFlight = 0;
    let peak = 0;
    const started: number[] = [];

    const pending = mapLimit(items, 2, async (item) => {
      started.push(item);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      try {
        return await gates[item]!.promise;
      } finally {
        inFlight -= 1;
      }
    });

    await Promise.resolve();
    expect(started).toEqual([0, 1]);
    expect(peak).toBe(2);

    // Resolve item 1 before item 0 to ensure result order still matches input order.
    gates[1]!.resolve('one');
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toEqual([0, 1, 2]);
    expect(peak).toBe(2);

    gates[0]!.resolve('zero');
    gates[2]!.resolve('two');
    await Promise.resolve();
    await Promise.resolve();
    gates[3]!.resolve('three');
    gates[4]!.resolve('four');

    await expect(pending).resolves.toEqual(['zero', 'one', 'two', 'three', 'four']);
    expect(peak).toBe(2);
  });

  it('aborts cleanly without launching queued items after signal aborts', async () => {
    const controller = new AbortController();
    const gates = [0, 1, 2].map(() => deferred<number>());
    const started: number[] = [];

    const pending = mapLimit([0, 1, 2], 2, async (item) => {
      started.push(item);
      return gates[item]!.promise;
    }, controller.signal);

    await Promise.resolve();
    expect(started).toEqual([0, 1]);
    controller.abort(new Error('cancelled'));
    await expect(pending).rejects.toThrow('cancelled');
    expect(started).toEqual([0, 1]);
  });

  it('rejects immediately when signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort(new Error('pre-aborted'));
    const started: number[] = [];
    await expect(mapLimit([0, 1], 2, async (item) => {
      started.push(item);
      return item;
    }, controller.signal)).rejects.toThrow('pre-aborted');
    expect(started).toEqual([]);
  });
});

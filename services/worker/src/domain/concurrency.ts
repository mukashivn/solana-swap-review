/** Runs async work over items with bounded concurrency, preserving input order. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError('Concurrency limit must be a positive integer.');
  }
  signal?.throwIfAborted();
  if (items.length === 0) return [];

  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let aborted = false;

  const runWorkers = async () => {
    const workerCount = Math.min(limit, items.length);
    const worker = async () => {
      while (!aborted && !signal?.aborted) {
        const index = nextIndex++;
        if (index >= items.length) return;
        const item = items[index]!;
        results[index] = await fn(item, index);
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  };

  if (!signal) {
    await runWorkers();
    return results;
  }

  let onAbort: (() => void) | undefined;
  try {
    await Promise.race([
      runWorkers(),
      new Promise<never>((_, reject) => {
        onAbort = () => {
          aborted = true;
          reject(signal.reason ?? new Error('Aborted'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
    return results;
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

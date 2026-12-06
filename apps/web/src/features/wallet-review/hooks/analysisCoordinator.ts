import { ApiError } from '../../../lib/api/errors';
import type { PoolComparisonV2 } from '../../../lib/api/client';
import type { AnalysisResult } from '../types';

type Outcome<T> = { type: 'result'; data: T } | { type: 'error'; error: ApiError };
export type AnalysisOutcome = Outcome<AnalysisResult>;
export type Subscription = { detach(): void; readonly started: boolean };
type Priority = 'detail' | 'review';
type Options = { fresh?: boolean; isCurrent?: () => boolean; onStart?: () => void };
type Consumer<T> = Omit<Options, 'fresh'> & { priority: Priority; settle: (outcome: Outcome<T>) => void };
type Job = { isDetail(): boolean; dispatch(): Promise<void>; cancel(): void };
type Entry<T> = { consumers: Set<Consumer<T>>; controller?: AbortController; job: Job };
type Transport<T> = (id: string, signal: AbortSignal) => Promise<T>;

export function safeError(error: unknown): ApiError {
  return error instanceof ApiError ? error : new ApiError('NETWORK_ERROR', 'The request failed.');
}
export function isReusableAnalysis({ analysis }: AnalysisResult): boolean {
  return analysis.status === 'available' || analysis.reason !== 'MARKET_DATA_UNAVAILABLE';
}
function isReusableComparison({ comparison }: PoolComparisonV2): boolean {
  return comparison.status === 'available' || comparison.reason !== 'PEER_DATA_UNAVAILABLE';
}

// One instance per list generation. Analysis and comparison have distinct entries and cache
// lifetimes, but their transports compete for the same two slots.
export class AnalysisCoordinator {
  private analysis = new Map<string, Entry<AnalysisResult>>();
  private comparisons = new Map<string, Entry<PoolComparisonV2>>();
  private comparisonCache = new Map<string, PoolComparisonV2>();
  private observers = new Set<Consumer<AnalysisResult>['settle']>();
  private jobs = new Set<Job>();
  private queue = new Set<Job>();
  private active = 0;
  private scheduled = false;
  private closed = false;

  constructor(private readonly transport: Transport<AnalysisResult>, private readonly cache: Map<string, AnalysisResult>,
    private readonly onResult?: (id: string, data: AnalysisResult) => void,
    private readonly comparison?: { generation: number; transport: Transport<PoolComparisonV2> }) {}

  observe(settle: Consumer<AnalysisResult>['settle']): () => void {
    this.observers.add(settle);
    return () => { this.observers.delete(settle); };
  }

  subscribe(id: string, priority: Priority, settle: Consumer<AnalysisResult>['settle'], options?: Options): Subscription {
    return this.attach(this.analysis, id, priority, settle, options, this.cache, isReusableAnalysis,
      signal => this.transport(id, signal), outcome => {
        for (const observer of this.observers) observer(outcome);
      }, data => this.onResult?.(id, data));
  }

  private comparisonKey(id: string) {
    return `comparison:${this.comparison?.generation}:${id}`;
  }

  getComparison(id: string): PoolComparisonV2 | undefined {
    return this.comparisonCache.get(this.comparisonKey(id));
  }

  subscribeComparison(id: string, settle: Consumer<PoolComparisonV2>['settle'], options?: Options): Subscription {
    const comparison = this.comparison;
    if (!comparison) return { started: false, detach() {} };
    return this.attach(this.comparisons, this.comparisonKey(id), 'detail', settle, options, this.comparisonCache,
      isReusableComparison, signal => comparison.transport(id, signal));
  }

  close() {
    this.closed = true;
    this.observers.clear();
    this.comparisonCache.clear();
    for (const job of this.jobs) job.cancel();
  }

  private attach<T>(entries: Map<string, Entry<T>>, key: string, priority: Priority,
    settle: Consumer<T>['settle'], options: Options | undefined, cache: Map<string, T>,
    isReusable: (data: T) => boolean, transport: (signal: AbortSignal) => Promise<T>,
    observe?: (outcome: Outcome<T>) => void, onResult?: (data: T) => void): Subscription {
    if (this.closed) return { started: false, detach() {} };
    let entry = entries.get(key);
    if (!entry && options?.fresh) cache.delete(key);
    const cached = !entry ? cache.get(key) : undefined;
    if (cached !== undefined && isReusable(cached)) {
      let attached = true;
      queueMicrotask(() => { if (attached && !this.closed && (options?.isCurrent?.() ?? true)) settle({ type: 'result', data: cached }); });
      return { started: true, detach() { attached = false; } };
    }
    if (!entry) {
      const consumers = new Set<Consumer<T>>();
      const detachEntry = () => {
        if (entries.get(key) === created) entries.delete(key);
        this.jobs.delete(job);
        this.queue.delete(job);
      };
      const job: Job = {
        isDetail: () => [...consumers].some(consumer => consumer.priority === 'detail'),
        cancel: () => {
          detachEntry();
          consumers.clear();
          created.controller?.abort();
        },
        dispatch: async () => {
          const current = () => {
            for (const consumer of consumers) if (consumer.isCurrent && !consumer.isCurrent()) consumers.delete(consumer);
            return consumers.size > 0;
          };
          if (!current()) { detachEntry(); return; }
          const controller = new AbortController();
          created.controller = controller;
          for (const consumer of consumers) consumer.onStart?.();
          let outcome: Outcome<T>;
          try { outcome = { type: 'result', data: await transport(controller.signal) }; }
          catch (error) { outcome = { type: 'error', error: safeError(error) }; }
          detachEntry();
          if (!controller.signal.aborted && !this.closed && current()) {
            if (outcome.type === 'result') {
              if (isReusable(outcome.data)) cache.set(key, outcome.data);
              onResult?.(outcome.data);
            }
            // Notify analysis review before draining queued rows, so a safety stop can detach them first.
            for (const consumer of consumers) consumer.settle(outcome);
            observe?.(outcome);
          }
          consumers.clear();
        },
      };
      const created: Entry<T> = { consumers, job };
      entry = created;
      entries.set(key, entry);
      this.jobs.add(job);
      this.queue.add(job);
    }
    const attachedEntry = entry;
    const consumer = { priority, settle, isCurrent: options?.isCurrent, onStart: options?.onStart };
    attachedEntry.consumers.add(consumer);
    if (attachedEntry.controller && options?.onStart) queueMicrotask(() => {
      if (attachedEntry.consumers.has(consumer) && (consumer.isCurrent?.() ?? true)) consumer.onStart?.();
    });
    this.schedule();
    return {
      get started() { return !!attachedEntry.controller; },
      detach: () => {
        attachedEntry.consumers.delete(consumer);
        if (attachedEntry.consumers.size === 0) attachedEntry.job.cancel();
      },
    };
  }

  private schedule() {
    if (this.scheduled || this.closed) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      while (!this.closed && this.active < 2) {
        const next = [...this.queue].find(job => job.isDetail()) ?? this.queue.values().next().value;
        if (!next) break;
        this.queue.delete(next);
        this.active++;
        void next.dispatch().finally(() => { this.active--; this.schedule(); });
      }
    });
  }
}

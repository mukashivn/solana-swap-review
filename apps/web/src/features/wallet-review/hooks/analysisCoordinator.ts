import { ApiError } from '../../../lib/api/errors';
import type { AnalysisResult } from '../types';

export type AnalysisOutcome = { type: 'result'; data: AnalysisResult } | { type: 'error'; error: ApiError };
export type Subscription = { detach(): void; readonly started: boolean };
type Priority = 'detail' | 'review';
type Consumer = { priority: Priority; settle: (outcome: AnalysisOutcome) => void; isCurrent?: () => boolean; onStart?: () => void };
type Entry = { id: string; consumers: Set<Consumer>; controller?: AbortController };

export function safeError(error: unknown): ApiError {
  return error instanceof ApiError ? error : new ApiError('NETWORK_ERROR', 'The request failed.');
}
export function isReusableAnalysis({ analysis }: AnalysisResult): boolean {
  return analysis.status === 'available' || analysis.reason !== 'MARKET_DATA_UNAVAILABLE';
}

// One instance per list generation. Consumers share a transport, not an abort controller.
export class AnalysisCoordinator {
  private entries = new Map<string, Entry>();
  private observers = new Set<Consumer['settle']>();
  private active = 0;
  private scheduled = false;
  private closed = false;

  constructor(private readonly transport: (id: string, signal: AbortSignal) => Promise<AnalysisResult>,
    private readonly cache: Map<string, AnalysisResult>, private readonly onResult?: (id: string, data: AnalysisResult) => void) {}

  observe(settle: Consumer['settle']): () => void {
    this.observers.add(settle);
    return () => { this.observers.delete(settle); };
  }

  subscribe(id: string, priority: Priority, settle: Consumer['settle'], options?: { fresh?: boolean; isCurrent?: () => boolean; onStart?: () => void }): Subscription {
    if (this.closed) return { started: false, detach() {} };
    let entry = this.entries.get(id);
    if (!entry && options?.fresh) this.cache.delete(id);
    const cached = !entry && this.cache.get(id);
    if (cached && isReusableAnalysis(cached)) {
      let attached = true;
      queueMicrotask(() => { if (attached && !this.closed && (options?.isCurrent?.() ?? true)) settle({type:'result', data:cached}); });
      return { started: true, detach() { attached = false; } };
    }
    if (!entry) {
      entry = { id, consumers: new Set() };
      this.entries.set(id, entry);
    }
    const attachedEntry = entry;
    const consumer = { priority, settle, isCurrent: options?.isCurrent, onStart: options?.onStart };
    entry.consumers.add(consumer);
    if (entry.controller && options?.onStart) queueMicrotask(() => {
      if (entry.consumers.has(consumer) && (consumer.isCurrent?.() ?? true)) consumer.onStart?.();
    });
    this.schedule();
    return {
      get started() { return !!attachedEntry.controller; },
      detach: () => {
        attachedEntry.consumers.delete(consumer);
        if (attachedEntry.consumers.size === 0) this.drop(attachedEntry);
      },
    };
  }

  close() {
    this.closed = true;
    this.observers.clear();
    for (const entry of this.entries.values()) {
      entry.consumers.clear();
      this.drop(entry);
    }
  }

  private drop(entry: Entry) {
    if (this.entries.get(entry.id) === entry) this.entries.delete(entry.id);
    entry.controller?.abort();
  }

  private schedule() {
    if (this.scheduled || this.closed) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      while (!this.closed && this.active < 2) {
        const queued = [...this.entries.values()].filter(entry => !entry.controller);
        const next = queued.find(entry => [...entry.consumers].some(c => c.priority === 'detail')) ?? queued[0];
        if (!next) break;
        for (const consumer of next.consumers) if (consumer.isCurrent && !consumer.isCurrent()) next.consumers.delete(consumer);
        if (next.consumers.size === 0) this.drop(next);
        else void this.dispatch(next);
      }
    });
  }

  private async dispatch(entry: Entry) {
    const controller = new AbortController();
    entry.controller = controller;
    this.active++;
    for (const consumer of entry.consumers) consumer.onStart?.();
    let outcome: AnalysisOutcome;
    try { outcome = { type: 'result', data: await this.transport(entry.id, controller.signal) }; }
    catch (error) { outcome = { type: 'error', error: safeError(error) }; }
    this.active--;
    if (this.entries.get(entry.id) === entry) this.entries.delete(entry.id);
    if (!controller.signal.aborted && !this.closed) {
      for (const consumer of entry.consumers) if (consumer.isCurrent && !consumer.isCurrent()) entry.consumers.delete(consumer);
    }
    if (entry.consumers.size && !controller.signal.aborted && !this.closed) {
      if (outcome.type === 'result') {
        if (isReusableAnalysis(outcome.data)) this.cache.set(entry.id, outcome.data);
        this.onResult?.(entry.id, outcome.data);
      }
      // Notify review before draining queued rows, so a safety stop can detach them first.
      for (const consumer of entry.consumers) consumer.settle(outcome);
      for (const observer of this.observers) observer(outcome);
    }
    entry.consumers.clear();
    this.schedule();
  }
}

import type { AnalysisResult, PoolTrade } from '../types';
import { rankReview, sampleReview } from '../utils/reviewSample';
import type { AnalysisCoordinator, AnalysisOutcome, Subscription } from './analysisCoordinator';

type StopCode = 'RATE_LIMITED' | 'UPSTREAM_THROTTLED' | 'MARKET_DATA_UNAVAILABLE' | 'UPSTREAM_UNAVAILABLE' | 'SERVICE_UNAVAILABLE';
type Stop = { code: StopCode; retryAfterSeconds?: number };
export type LegOutcomeState = 'pending' | 'running' | 'analysed' | 'unavailable' | 'failed' | 'skipped';
export type ReviewOutcome = AnalysisOutcome | { type: 'queued' | 'in-flight' | 'timed-out' } | { type: 'skipped'; stop: Stop };
export type ReviewRow = { trade: PoolTrade; outcome: ReviewOutcome };
export type ReviewSnapshot = {
  status: 'running' | 'complete' | 'partial';
  rows: readonly ReviewRow[];
  analysed: number;
  ranked: ReturnType<typeof rankReview>;
  stop?: Stop;
  timedOut: boolean;
  retryAfterUntil?: number;
};
export type ReviewRun = { readonly running: boolean; cancel(): void };
const unfinished = (row: ReviewRow) => row.outcome.type === 'queued' || row.outcome.type === 'in-flight';
const active = new WeakMap<AnalysisCoordinator, ReviewRun>();

export function legOutcomeState(outcome: ReviewOutcome): LegOutcomeState {
  switch (outcome.type) {
    case 'queued':
      return 'pending';
    case 'in-flight':
      return 'running';
    case 'result':
      return outcome.data.analysis.status === 'available' ? 'analysed' : 'unavailable';
    case 'skipped':
      return 'skipped';
    case 'error':
    case 'timed-out':
      return 'failed';
  }
}

function safetyStop(outcome: AnalysisOutcome): Stop | undefined {
  if (outcome.type === 'result') {
    if (outcome.data.analysis.status === 'unavailable' && outcome.data.analysis.reason === 'MARKET_DATA_UNAVAILABLE') return { code: 'MARKET_DATA_UNAVAILABLE' };
    return;
  }
  const { code, retryAfterSeconds } = outcome.error;
  if (code === 'RATE_LIMITED' || code === 'UPSTREAM_THROTTLED' || code === 'UPSTREAM_UNAVAILABLE' || code === 'SERVICE_UNAVAILABLE') return { code, retryAfterSeconds };
}

function deriveRunStatus(rows: readonly ReviewRow[], running: boolean): ReviewSnapshot['status'] {
  if (running) return 'running';
  return rows.some((row) => {
    const leg = legOutcomeState(row.outcome);
    return leg === 'failed' || leg === 'skipped';
  }) ? 'partial' : 'complete';
}

function computeRetryAfterUntil(stop: Stop | undefined, nowMs: number): number | undefined {
  if (
    (stop?.code === 'RATE_LIMITED' || stop?.code === 'UPSTREAM_THROTTLED') &&
    typeof stop.retryAfterSeconds === 'number' &&
    stop.retryAfterSeconds > 0
  ) {
    return nowMs + stop.retryAfterSeconds * 1000;
  }
  return undefined;
}

function executeBatch(
  coordinator: AnalysisCoordinator,
  initialRows: ReviewRow[],
  targetIndices: readonly number[],
  emit: (snapshot: ReviewSnapshot) => void,
  fresh = false,
): ReviewRun {
  const existing = active.get(coordinator);
  if (existing) return existing;
  const rows: ReviewRow[] = initialRows.map((row, idx) =>
    targetIndices.includes(idx) ? { trade: row.trade, outcome: { type: 'queued' } } : row,
  );
  const subs = new Map<number, Subscription>();
  const deadline = performance.now() + 25_000;
  let running = true;
  let stop: Stop | undefined;
  let retryAfterUntil: number | undefined;
  const run: ReviewRun = { get running() { return running; }, cancel: finish };
  active.set(coordinator, run);
  const timer = setTimeout(expire, 25_000);

  function finish() {
    if (!running) return;
    running = false;
    active.delete(coordinator);
    clearTimeout(timer);
    unobserve();
    subs.forEach((sub) => sub.detach());
  }
  function publish(timedOut = false) {
    const results: AnalysisResult[] = rows.flatMap(({ outcome }) => outcome.type === 'result' ? [outcome.data] : []);
    emit({
      status: deriveRunStatus(rows, running),
      rows: [...rows],
      analysed: results.length,
      ranked: running ? [] : rankReview(results),
      stop,
      timedOut,
      retryAfterUntil,
    });
  }
  function expire() {
    if (!running) return;
    rows.forEach((row, i) => { if (unfinished(row)) rows[i] = { ...row, outcome: { type: 'timed-out' } }; });
    finish();
    publish(true);
  }
  function withinDeadline() {
    if (running && performance.now() >= deadline) expire();
    return running;
  }
  function latch(outcome: AnalysisOutcome) {
    if (stop) return false;
    const signal = safetyStop(outcome);
    if (!signal) return false;
    stop = signal;
    retryAfterUntil = computeRetryAfterUntil(signal, Date.now());
    rows.forEach((row, j) => {
      const sub = subs.get(j);
      if (unfinished(row) && sub && !sub.started) {
        rows[j] = { ...row, outcome: { type: 'skipped', stop: signal } };
        sub.detach();
      }
    });
    return true;
  }
  function settle() {
    if (!rows.some(unfinished)) finish();
    publish();
  }
  const unobserve = coordinator.observe((outcome) => {
    if (withinDeadline() && latch(outcome)) settle();
  });
  for (const i of targetIndices) {
    const trade = rows[i]!.trade;
    subs.set(i, coordinator.subscribe(trade.id, 'review', (outcome) => {
      if (!running) return;
      rows[i] = { trade, outcome };
      latch(outcome);
      settle();
    }, {
      fresh,
      isCurrent: withinDeadline,
      onStart: () => {
        if (rows[i]!.outcome.type === 'queued') {
          rows[i] = { trade, outcome: { type: 'in-flight' } };
          publish();
        }
      },
    }));
  }
  if (!rows.some(unfinished)) finish();
  publish();
  return run;
}

export function startReview(coordinator: AnalysisCoordinator, trades: readonly PoolTrade[], emit: (snapshot: ReviewSnapshot) => void): ReviewRun {
  const existing = active.get(coordinator);
  if (existing) return existing;
  const rows: ReviewRow[] = sampleReview(trades).map((trade) => ({ trade, outcome: { type: 'queued' } }));
  return executeBatch(coordinator, rows, rows.map((_, i) => i), emit, false);
}

/** Retries only failed/skipped legs from a finished snapshot, honoring any Retry-After cooldown. */
export function retryFailedReview(
  coordinator: AnalysisCoordinator,
  snapshot: ReviewSnapshot,
  emit: (snapshot: ReviewSnapshot) => void,
  nowMs = Date.now(),
): ReviewRun | null {
  const existing = active.get(coordinator);
  if (existing) return existing;
  if (snapshot.retryAfterUntil !== undefined && nowMs < snapshot.retryAfterUntil) return null;
  const targets: number[] = [];
  snapshot.rows.forEach((row, idx) => {
    const leg = legOutcomeState(row.outcome);
    if (leg === 'failed' || leg === 'skipped') targets.push(idx);
  });
  if (targets.length === 0) return null;
  return executeBatch(coordinator, [...snapshot.rows], targets, emit, true);
}

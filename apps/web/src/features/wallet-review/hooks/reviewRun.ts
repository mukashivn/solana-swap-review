import type { AnalysisResult, PoolTrade } from '../types';
import { rankReview, sampleReview } from '../utils/reviewSample';
import type { AnalysisCoordinator, AnalysisOutcome, Subscription } from './analysisCoordinator';

type StopCode = 'RATE_LIMITED' | 'UPSTREAM_THROTTLED' | 'MARKET_DATA_UNAVAILABLE' | 'UPSTREAM_UNAVAILABLE' | 'SERVICE_UNAVAILABLE';
type Stop = { code: StopCode; retryAfterSeconds?: number };
export type ReviewOutcome = AnalysisOutcome | { type: 'queued' | 'in-flight' | 'timed-out' } | { type: 'skipped'; stop: Stop };
export type ReviewRow = { trade: PoolTrade; outcome: ReviewOutcome };
export type ReviewSnapshot = { status: 'running' | 'complete'; rows: readonly ReviewRow[]; analysed: number;
  ranked: ReturnType<typeof rankReview>; stop?: Stop; timedOut: boolean };
export type ReviewRun = { readonly running: boolean; cancel(): void };
const unfinished = (row: ReviewRow) => row.outcome.type === 'queued' || row.outcome.type === 'in-flight';
const active = new WeakMap<AnalysisCoordinator, ReviewRun>();

function safetyStop(outcome: AnalysisOutcome): Stop | undefined {
  if (outcome.type === 'result') {
    if (outcome.data.analysis.status === 'unavailable' && outcome.data.analysis.reason === 'MARKET_DATA_UNAVAILABLE') return {code: 'MARKET_DATA_UNAVAILABLE'};
    return;
  }
  const { code, retryAfterSeconds } = outcome.error;
  if (code === 'RATE_LIMITED' || code === 'UPSTREAM_THROTTLED' || code === 'UPSTREAM_UNAVAILABLE' || code === 'SERVICE_UNAVAILABLE') return {code, retryAfterSeconds};
}

export function startReview(coordinator: AnalysisCoordinator, trades: readonly PoolTrade[], emit: (snapshot: ReviewSnapshot) => void): ReviewRun {
  const existing = active.get(coordinator);
  if (existing) return existing;
  const rows: ReviewRow[] = sampleReview(trades).map(trade => ({trade, outcome:{type:'queued'}}));
  const subs: Subscription[] = [];
  const deadline = performance.now() + 25_000;
  let running = true;
  let stop: Stop | undefined;
  const run = { get running() { return running; }, cancel: finish };
  active.set(coordinator, run);
  const timer = setTimeout(expire, 25_000);

  function finish() {
    if (!running) return;
    running = false;
    active.delete(coordinator);
    clearTimeout(timer);
    unobserve();
    subs.forEach(sub => sub.detach());
  }
  function publish(timedOut = false) {
    const results: AnalysisResult[] = rows.flatMap(({outcome}) => outcome.type === 'result' ? [outcome.data] : []);
    emit({status: running ? 'running' : 'complete', rows: [...rows], analysed: results.length,
      ranked: running ? [] : rankReview(results), stop, timedOut});
  }
  function expire() {
    if (!running) return;
    rows.forEach((row, i) => { if (unfinished(row)) rows[i] = {...row, outcome:{type:'timed-out'}}; });
    finish(); publish(true);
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
    rows.forEach((row, j) => {
      if (unfinished(row) && !subs[j].started) {
        rows[j] = {...row, outcome:{type:'skipped', stop:signal}};
        subs[j].detach();
      }
    });
    return true;
  }
  function settle() {
    if (!rows.some(unfinished)) finish();
    publish();
  }
  const unobserve = coordinator.observe(outcome => {
    if (withinDeadline() && latch(outcome)) settle();
  });
  rows.forEach(({trade}, i) => {
    subs.push(coordinator.subscribe(trade.id, 'review', outcome => {
      // The coordinator checks the deadline before publishing this same outcome to cache and subscribers.
      if (!running) return;
      rows[i] = {trade, outcome};
      latch(outcome);
      settle();
    }, {isCurrent: withinDeadline, onStart: () => {
      if (rows[i].outcome.type === 'queued') {
        rows[i] = {trade, outcome:{type:'in-flight'}};
        publish();
      }
    }}));
  });
  if (!rows.length) finish();
  publish();
  return run;
}

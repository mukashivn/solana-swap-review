import { UpstreamThrottledError } from './types';

const READ_LIMITS = { discovery: 2, history: 3, trades: 3 } as const;
const TRADE_WINDOW_MS = 60_000;
const MAX_TRADES_PER_WINDOW = 30;
const VERIFICATION_TIMEOUT_MS = 6_000;
const COMPARISON_TIMEOUT_MS = 10_000;

export type PairReadKind = keyof typeof READ_LIMITS;

export interface PairReadBudget {
  readonly upstreamCalls: number;
  readonly verificationDeadlineMs: number;
  /** Call immediately before dispatch. Any granted start counts, including failures and aborts. */
  tryStart(kind: PairReadKind): boolean;
  /** Forward throttling errors from all pair reads, not only trades. */
  observeError(error: unknown): void;
  recordThrottle(retryAfterSeconds?: number): void;
}

/** One instance per isolate. State is synchronous; denied starts are never queued. */
export class TradeBudget {
  readonly #starts: number[] = [];
  #pauseUntilMs = -Infinity;

  constructor(private readonly clock: () => number = Date.now) {}

  #reserveTrade(nowMs: number): boolean {
    if (nowMs < this.#pauseUntilMs) return false;
    while (this.#starts.length && nowMs - this.#starts[0] >= TRADE_WINDOW_MS) {
      this.#starts.shift();
    }
    if (this.#starts.length >= MAX_TRADES_PER_WINDOW) return false;
    this.#starts.push(nowMs);
    return true;
  }

  startRequest(startedAtMs = this.clock()): PairReadBudget {
    const starts: Record<PairReadKind, number> = { discovery: 0, history: 0, trades: 0 };
    const verificationDeadlineMs = startedAtMs + VERIFICATION_TIMEOUT_MS;
    let tradesStopped = false;

    const recordThrottle = (retryAfterSeconds?: number) => {
      tradesStopped = true;
      const retryAfterMs = retryAfterSeconds !== undefined && Number.isSafeInteger(retryAfterSeconds)
        ? retryAfterSeconds * 1_000
        : 0;
      this.#pauseUntilMs = Math.max(this.#pauseUntilMs, this.clock() + Math.max(TRADE_WINDOW_MS, retryAfterMs));
    };

    return {
      get upstreamCalls() { return starts.discovery + starts.history + starts.trades; },
      verificationDeadlineMs,
      tryStart: (kind) => {
        const nowMs = this.clock();
        if (nowMs >= startedAtMs + COMPARISON_TIMEOUT_MS || starts[kind] >= READ_LIMITS[kind]) return false;
        if (kind === 'trades' && (tradesStopped || nowMs >= verificationDeadlineMs || !this.#reserveTrade(nowMs))) return false;
        starts[kind]++;
        return true;
      },
      observeError: (error) => {
        if (error instanceof UpstreamThrottledError) recordThrottle(error.retryAfterSeconds ?? error.retryAfterDateSeconds);
      },
      recordThrottle,
    };
  }
}

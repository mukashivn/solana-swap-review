import type { TokenLabel } from '../domain/tokenLabels';

export const LABEL_CACHE_CAPACITY = 2_048;
export const POSITIVE_TTL_MS = 3_600_000;
export const OMISSION_TTL_MS = 300_000;
export const TRANSIENT_TTL_MS = 60_000;
/** Longer than the 8 s route budget so an abandoned fetch cannot block a mint for long. */
export const RESERVATION_MS = 10_000;

export type CachedLabel =
  | { kind: 'label'; label: TokenLabel }
  | { kind: 'omitted' }
  | { kind: 'cooldown' };

type Entry = { value: CachedLabel; expiresAt: number };

/**
 * Per-isolate, bounded, in-memory token label cache keyed by exact mint. Holds plain data only:
 * never wallets, trades or shared I/O promises.
 */
export class TokenLabelCache {
  readonly #entries = new Map<string, Entry>();
  readonly #reserved = new Map<string, number>();

  get size(): number {
    return this.#entries.size;
  }

  get(mint: string, nowMs: number): CachedLabel | undefined {
    const entry = this.#entries.get(mint);
    if (!entry) return undefined;
    this.#entries.delete(mint);
    if (nowMs >= entry.expiresAt) return undefined;
    this.#entries.set(mint, entry);
    return entry.value;
  }

  #put(mint: string, value: CachedLabel, ttlMs: number, nowMs: number): void {
    this.#entries.delete(mint);
    if (this.#entries.size >= LABEL_CACHE_CAPACITY) {
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    this.#entries.set(mint, { value, expiresAt: nowMs + ttlMs });
  }

  setLabel(label: TokenLabel, nowMs: number): void {
    this.#put(label.mint, { kind: 'label', label }, POSITIVE_TTL_MS, nowMs);
  }

  setOmission(mint: string, nowMs: number): void {
    this.#put(mint, { kind: 'omitted' }, OMISSION_TTL_MS, nowMs);
  }

  setTransient(mint: string, nowMs: number): void {
    this.#put(mint, { kind: 'cooldown' }, TRANSIENT_TTL_MS, nowMs);
  }

  /** Claims the mints with no fresh answer and no live reservation. Returns only the claimed ones. */
  reserve(mints: readonly string[], nowMs: number): string[] {
    const claimed: string[] = [];
    for (const mint of mints) {
      if (this.get(mint, nowMs)) continue;
      const until = this.#reserved.get(mint);
      if (until !== undefined && nowMs < until) continue;
      this.#reserved.set(mint, nowMs + RESERVATION_MS);
      claimed.push(mint);
    }
    return claimed;
  }

  release(mints: readonly string[], _nowMs: number): void {
    for (const mint of mints) this.#reserved.delete(mint);
  }
}

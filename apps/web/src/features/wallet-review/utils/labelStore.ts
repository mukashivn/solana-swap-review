import { isCuratedToken, type ProviderLabel, type ProviderLabels } from './tokenMetadata';

export const TAB_LABEL_CAP = 250;
export const TAB_LABEL_TTL_MS = 3_600_000;
export const ATTEMPT_CAP = 100;
export const ATTEMPT_TTL_MS = 300_000;
export const MINTS_PER_BATCH = 30;
export const LABELS_PER_LIST = 60;

const SYMBOL_MAX = 24;
const NAME_MAX = 64;
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
// Control, zero-width and bidi override/isolate characters.
const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

function plainText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\t\n\r]/g, ' ').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
  return cleaned ? Array.from(cleaned).slice(0, max).join('').trim() || null : null;
}

/** Defensive parse of a labels array from the network: invalid entries are dropped, never thrown. */
export function parseProviderLabels(value: unknown, max: number): Map<string, ProviderLabel> {
  const parsed = new Map<string, ProviderLabel>();
  if (!Array.isArray(value)) return parsed;
  for (const item of value.slice(0, max)) {
    if (typeof item !== 'object' || item === null) continue;
    const { mint, symbol, name, source } = item as Record<string, unknown>;
    if (typeof mint !== 'string' || !ADDRESS.test(mint) || source !== 'provider') continue;
    const label = { symbol: plainText(symbol, SYMBOL_MAX), name: plainText(name, NAME_MAX) };
    if (label.symbol || label.name) parsed.set(mint, label);
  }
  return parsed;
}

/** First 30 distinct non-curated mints by row order, sell side then buy side (mirrors the Worker selection). */
export function selectColdMints(
  trades: readonly { tokenIn: { mint: string }; tokenOut: { mint: string } }[],
  known: ProviderLabels,
): string[] {
  const picked: string[] = [];
  const seen = new Set<string>();
  for (const trade of trades) {
    for (const { mint } of [trade.tokenIn, trade.tokenOut]) {
      if (picked.length >= MINTS_PER_BATCH) return picked;
      if (seen.has(mint) || isCuratedToken(mint)) continue;
      seen.add(mint);
      if (!known.has(mint)) picked.push(mint);
    }
  }
  return picked;
}

/**
 * Tab-memory only (never persisted): at most 250 labels for at most one hour, and a short record of
 * recent metadata attempts so the same list is not requested again within five minutes.
 */
export class LabelStore {
  readonly #labels = new Map<string, { label: ProviderLabel; at: number }>();
  readonly #attempts = new Map<string, number>();

  merge(labels: ReadonlyMap<string, ProviderLabel>, now: number): void {
    for (const [mint, label] of labels) {
      this.#labels.delete(mint);
      this.#labels.set(mint, { label, at: now });
    }
    this.#prune(now);
    while (this.#labels.size > TAB_LABEL_CAP) {
      const oldest = this.#labels.keys().next().value;
      if (oldest === undefined) break;
      this.#labels.delete(oldest);
    }
  }

  #prune(now: number): void {
    for (const [mint, entry] of this.#labels) if (now - entry.at >= TAB_LABEL_TTL_MS) this.#labels.delete(mint);
  }

  snapshot(now: number): ProviderLabels {
    this.#prune(now);
    return new Map([...this.#labels].map(([mint, entry]) => [mint, entry.label]));
  }

  /** True once per distinct mint set per five minutes; records the attempt. */
  claimAttempt(mints: readonly string[], now: number): boolean {
    for (const [key, at] of this.#attempts) if (now - at >= ATTEMPT_TTL_MS) this.#attempts.delete(key);
    const key = [...mints].sort().join(',');
    if (this.#attempts.has(key)) return false;
    while (this.#attempts.size >= ATTEMPT_CAP) {
      const oldest = this.#attempts.keys().next().value;
      if (oldest === undefined) break;
      this.#attempts.delete(oldest);
    }
    this.#attempts.set(key, now);
    return true;
  }
}

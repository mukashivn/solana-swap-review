const TTL_MS = 30_000;
const MAX_ENTRIES = 200;

export type ProviderMode = 'coingecko' | 'synthetic';

export interface CacheEntry<T> {
  readonly response: T;
  readonly cachedAtMs: number;
  readonly hadPartialSearch: boolean;
}

export function makeEnvKey(liveEnabled: boolean, providerMode: ProviderMode): string {
  return `${liveEnabled}:${providerMode}`;
}

export class IsolateCache<T> {
  readonly #entries = new Map<string, CacheEntry<T>>();

  get(envKey: string, walletAddress: string, nowMs: number): CacheEntry<T> | undefined {
    const key = `${envKey}:${walletAddress}`;
    const entry = this.#entries.get(key);
    if (!entry) return undefined;
    this.#entries.delete(key);
    if (nowMs - entry.cachedAtMs >= TTL_MS) return undefined;
    this.#entries.set(key, entry);
    return entry;
  }

  set(envKey: string, walletAddress: string, response: T, nowMs: number, hadPartialSearch = false): void {
    const key = `${envKey}:${walletAddress}`;
    this.#entries.delete(key);
    if (this.#entries.size >= MAX_ENTRIES) {
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    this.#entries.set(key, { response, cachedAtMs: nowMs, hadPartialSearch });
  }
}

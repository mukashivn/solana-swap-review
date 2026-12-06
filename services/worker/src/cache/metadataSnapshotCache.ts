export const SNAPSHOT_TTL_MS = 30_000;
export const SNAPSHOT_CAPACITY = 200;
export const SNAPSHOT_MINTS = 30;

type Snapshot = { mints: readonly string[]; issuedAt: number };

function opaqueRef(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16)); // 128 bits
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Short-lived opaque references to a server-derived mint list. The reference carries mints only:
 * no wallet, trade or price data. Each reference is consumed exactly once.
 */
export class MetadataSnapshotCache {
  readonly #entries = new Map<string, Snapshot>();

  get size(): number {
    return this.#entries.size;
  }

  issue(mints: readonly string[], nowMs: number): string {
    const distinct = [...new Set(mints)].slice(0, SNAPSHOT_MINTS);
    let ref = opaqueRef();
    while (this.#entries.has(ref)) ref = opaqueRef();
    if (this.#entries.size >= SNAPSHOT_CAPACITY) {
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    this.#entries.set(ref, { mints: distinct, issuedAt: nowMs });
    return ref;
  }

  /** Returns the mints once, or undefined when the ref is unknown, used or expired. */
  consume(ref: string, nowMs: number): readonly string[] | undefined {
    const entry = this.#entries.get(ref);
    if (!entry) return undefined;
    this.#entries.delete(ref);
    return nowMs - entry.issuedAt >= SNAPSHOT_TTL_MS ? undefined : entry.mints;
  }
}

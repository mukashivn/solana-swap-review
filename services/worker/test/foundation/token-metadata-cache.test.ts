import { describe, expect, it } from 'vitest';
import { MetadataSnapshotCache } from '../../src/cache/metadataSnapshotCache';
import { LABEL_CACHE_CAPACITY, TokenLabelCache } from '../../src/cache/tokenMetadataCache';
import { parseMultiTokens, sanitizeLabelText, tokenLabelsFromIncluded } from '../../src/domain/tokenLabels';

const HOUR = 3_600_000;
const label = (m: string, symbol = 'AAA') => ({ mint: m, symbol, name: 'Alpha', source: 'provider' as const });

describe('token label cache (T019, T023)', () => {
  it('keeps positive labels for 1h, omissions for 5m, transient failures for at most 60s', () => {
    const cache = new TokenLabelCache();
    const a = 'mintA', b = 'mintB', c = 'mintC';
    cache.setLabel(label(a), 0);
    cache.setOmission(b, 0);
    cache.setTransient(c, 0);
    expect(cache.get(a, HOUR - 1)).toEqual({ kind: 'label', label: label(a) });
    expect(cache.get(a, HOUR)).toBeUndefined();
    expect(cache.get(b, 5 * 60_000 - 1)).toEqual({ kind: 'omitted' });
    expect(cache.get(b, 5 * 60_000)).toBeUndefined();
    expect(cache.get(c, 59_999)).toEqual({ kind: 'cooldown' });
    expect(cache.get(c, 60_000)).toBeUndefined();
  });

  it('evicts the least recently used entry beyond 2,048', () => {
    const cache = new TokenLabelCache();
    expect(LABEL_CACHE_CAPACITY).toBe(2048);
    for (let i = 0; i < LABEL_CACHE_CAPACITY + 1; i++) cache.setLabel(label(`m${i}`), 0);
    expect(cache.size).toBe(2048);
    expect(cache.get('m0', 1)).toBeUndefined();
    expect(cache.get('m1', 1)?.kind).toBe('label');
  });

  it('reserves each mint for one fetch at a time and expires abandoned reservations', () => {
    const cache = new TokenLabelCache();
    const first = cache.reserve(['x', 'y'], 0);
    expect(first).toEqual(['x', 'y']);
    expect(cache.reserve(['x', 'y', 'z'], 1)).toEqual(['z']);
    cache.release(['x'], 2);
    expect(cache.reserve(['x'], 3)).toEqual(['x']);
    // y was never released: becomes available again after the reservation window.
    expect(cache.reserve(['y'], 30_000)).toEqual(['y']);
  });

  it('never reserves a mint that already has a fresh answer', () => {
    const cache = new TokenLabelCache();
    cache.setLabel(label('hit'), 0);
    cache.setOmission('none', 0);
    expect(cache.reserve(['hit', 'none', 'new'], 1)).toEqual(['new']);
  });
});

describe('metadata snapshot refs (T019, T023)', () => {
  it('issues opaque unguessable refs and consumes each exactly once', () => {
    const refs = new MetadataSnapshotCache();
    const a = refs.issue(['m1', 'm2'], 0);
    const b = refs.issue(['m1'], 0);
    expect(a).toMatch(/^[A-Za-z0-9_-]{22,64}$/);
    expect(a).not.toBe(b);
    expect(refs.consume(a, 1)).toEqual(['m1', 'm2']);
    expect(refs.consume(a, 2)).toBeUndefined();
  });

  it('expires after 30 seconds and keeps at most 200, dropping the oldest', () => {
    const refs = new MetadataSnapshotCache();
    const old = refs.issue(['m'], 0);
    expect(refs.consume(old, 30_000)).toBeUndefined();
    const first = refs.issue(['m'], 0);
    for (let i = 0; i < 200; i++) refs.issue(['m'], 0);
    expect(refs.size).toBe(200);
    expect(refs.consume(first, 1)).toBeUndefined();
  });

  it('caps a ref at 30 distinct mints and carries no wallet or trade fields', () => {
    const refs = new MetadataSnapshotCache();
    const many = Array.from({ length: 45 }, (_, i) => `m${i}`);
    const ref = refs.issue([...many, 'm0'], 0);
    const mints = refs.consume(ref, 1)!;
    expect(mints).toHaveLength(30);
    expect(new Set(mints).size).toBe(30);
  });
});

describe('token label normalization (T019, T024)', () => {
  it('strips control characters and bidi overrides, collapses spaces and bounds length', () => {
    expect(sanitizeLabelText('  US\u202EDC\u0000  Coin\n', 24)).toBe('USDC Coin');
    expect(sanitizeLabelText('\u200B\u2066\u2069', 24)).toBeNull();
    expect(sanitizeLabelText('x'.repeat(100), 24)).toBe('x'.repeat(24));
    expect(sanitizeLabelText(42, 24)).toBeNull();
  });

  it('reads only requested mints from a batch and ignores extra fields and unsolicited rows', () => {
    const parsed = parseMultiTokens({
      data: [
        { type: 'token', attributes: { address: 'A', symbol: 'AAA', name: 'Alpha', price_usd: '9', image_url: 'https://x' } },
        { type: 'token', attributes: { address: 'Z', symbol: 'ZZZ', name: 'Zed' } },
      ],
    }, new Set(['A', 'B']));
    expect(parsed).toEqual({ labels: [{ mint: 'A', symbol: 'AAA', name: 'Alpha', source: 'provider' }], omitted: ['B'] });
    expect(JSON.stringify(parsed)).not.toContain('price_usd');
    expect(JSON.stringify(parsed)).not.toContain('image_url');
  });

  it('suppresses a mint that appears twice with different labels', () => {
    const parsed = parseMultiTokens({
      data: [
        { type: 'token', attributes: { address: 'A', symbol: 'AAA', name: 'Alpha' } },
        { type: 'token', attributes: { address: 'A', symbol: 'EVIL', name: 'Alpha' } },
      ],
    }, new Set(['A']));
    expect(parsed).toEqual({ labels: [], omitted: ['A'] });
  });

  it('treats a row with no usable symbol and name as omitted and rejects a non-batch payload', () => {
    expect(parseMultiTokens({ data: [{ type: 'token', attributes: { address: 'A', symbol: '', name: null } }] }, new Set(['A'])))
      .toEqual({ labels: [], omitted: ['A'] });
    expect(parseMultiTokens({ nope: true }, new Set(['A']))).toBeNull();
    expect(parseMultiTokens(null, new Set(['A']))).toBeNull();
  });

  it('extracts labels from discovery included token resources only', () => {
    const labels = tokenLabelsFromIncluded({
      included: [
        { type: 'token', id: 't1', attributes: { address: 'A', symbol: 'AAA', name: 'Alpha', image_url: 'https://x' } },
        { type: 'dex', id: 'd1', attributes: { name: 'Orca' } },
      ],
    });
    expect(labels).toEqual([{ mint: 'A', symbol: 'AAA', name: 'Alpha', source: 'provider' }]);
  });
});

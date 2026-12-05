import { describe, expect, it } from 'vitest';
import { formatUpdatedAgo } from '../src/features/wallet-review/utils/formatting';

describe('formatUpdatedAgo', () => {
  const asOf = '2026-12-03T10:00:00.000Z';
  const at = (ms: number) => Date.parse(asOf) + ms;
  it('says just now for the first 5 seconds and for clock skew', () => {
    expect(formatUpdatedAgo(asOf, at(0))).toBe('Updated just now');
    expect(formatUpdatedAgo(asOf, at(4_999))).toBe('Updated just now');
    expect(formatUpdatedAgo(asOf, at(-3_000))).toBe('Updated just now');
  });
  it('uses seconds, minutes, hours, then days', () => {
    expect(formatUpdatedAgo(asOf, at(5_000))).toBe('Updated 5s ago');
    expect(formatUpdatedAgo(asOf, at(59_999))).toBe('Updated 59s ago');
    expect(formatUpdatedAgo(asOf, at(60_000))).toBe('Updated 1m ago');
    expect(formatUpdatedAgo(asOf, at(3_599_999))).toBe('Updated 59m ago');
    expect(formatUpdatedAgo(asOf, at(7_200_000))).toBe('Updated 2h ago');
    expect(formatUpdatedAgo(asOf, at(172_799_999))).toBe('Updated 47h ago');
    expect(formatUpdatedAgo(asOf, at(172_800_000))).toBe('Updated 2d ago');
  });
  it('returns an empty string for an invalid timestamp', () => {
    expect(formatUpdatedAgo('not-a-date', at(0))).toBe('');
  });
});

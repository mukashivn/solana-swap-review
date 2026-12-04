import { expect, it } from 'vitest';
import { rankReview, sampleReview } from '../src/features/wallet-review/utils/reviewSample';
import { available, row } from './review-fixtures';

it('takes five newest distinct IDs independently of rendered grouping', () => {
  const list = [row('z'), row('c', 4, 'a'), row('b', 5), row('a', 5), row('a', 1), row('d', 3), row('e', 2)];
  expect(sampleReview(list).map(r => r.id)).toEqual(['a','b','c','d','e']);
  expect(sampleReview(list.slice(0, 2)).map(r => r.id)).toEqual(['c','z']);
});
it('uses exact order after display eligibility; resolves ties before signature deduplication', () => {
  const values = [available(row('a', 1, 'same'), '0.05000000000000000000001'), available(row('b', 2, 'same'), '0.05'),
    available(row('c', 3), '0.05'), available(row('d', 3), '0.05'), available(row('e', 4), '0.0499'),
    { trade: row('f'), analysis: { status: 'unavailable', reason: 'NO_POOL' } } as const];
  expect(rankReview(values).map(r => r.trade.id)).toEqual(['a','c','d']);
  expect(rankReview(values.slice(4))).toEqual([]);
});

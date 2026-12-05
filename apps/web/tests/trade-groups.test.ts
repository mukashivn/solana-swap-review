import { expect, it } from 'vitest';
import { groupTrades } from '../src/features/wallet-review/utils/tradeGroups';
import { row } from './review-fixtures';

it('groups interleaved legs, preserves source leg order, and sorts groups by newest leg and ID', () => {
  const rows = [row('c', 1, 'shared'), row('z', 4), row('y', 4, 'shared'), row('a', 4), row('b', 2)];
  const groups = groupTrades(rows);
  expect(groups.map(g => [g.signature, g.legs.map(leg => leg.id)])).toEqual([
    ['a',['a']], ['shared',['c','y']], ['z',['z']], ['b',['b']],
  ]);
  expect(Object.keys(groups[1]).sort()).toEqual(['legs','signature']);
  expect(rows.map(r => r.id)).toEqual(['c','z','y','a','b']);
});

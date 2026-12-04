import type { PoolTrade } from '../types';
import { newestFirst } from './reviewSample';

type TradeGroup = { signature: string; legs: PoolTrade[] };

/** Display-only grouping; no synthetic amount, price or gap. */
export function groupTrades(trades: readonly PoolTrade[]): TradeGroup[] {
  const groups = new Map<string, TradeGroup>();
  const newest = new Map<string, PoolTrade>();
  for (const trade of trades) {
    const existing = groups.get(trade.signature);
    if (existing) existing.legs.push(trade);
    else groups.set(trade.signature, {signature: trade.signature, legs: [trade]});
    const prior = newest.get(trade.signature);
    if (!prior || newestFirst(trade, prior) < 0) newest.set(trade.signature, trade);
  }
  return [...groups.values()].sort((a, b) => newestFirst(newest.get(a.signature)!, newest.get(b.signature)!));
}

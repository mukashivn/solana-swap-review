import Decimal from 'decimal.js';
import type { AnalysisResult, AvailableAnalysis, PoolTrade } from '../types';
import { roundDisplayGap } from './formatting';

export function newestFirst(a: PoolTrade, b: PoolTrade): number {
  return Date.parse(b.occurredAt) - Date.parse(a.occurredAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function sampleReview(rows: readonly PoolTrade[]): PoolTrade[] {
  const seen = new Set<string>();
  return [...rows].sort(newestFirst).filter(row => {
    if (seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  }).slice(0, 5);
}

type RankedResult = AnalysisResult & { analysis: AvailableAnalysis };
export function rankReview(results: readonly AnalysisResult[]): RankedResult[] {
  const eligible = results.filter((r): r is RankedResult =>
    r.analysis.status === 'available' && roundDisplayGap(r.analysis.gapBps).gt(0));
  eligible.sort((a, b) => new Decimal(b.analysis.gapBps).cmp(a.analysis.gapBps) || newestFirst(a.trade, b.trade));
  const signatures = new Set<string>();
  return eligible.filter(({ trade }) => {
    if (signatures.has(trade.signature)) return false;
    signatures.add(trade.signature);
    return true;
  }).slice(0, 3);
}

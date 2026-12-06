import type { AnalysisResult, PoolTrade } from '../src/features/wallet-review/types';
export function row(id: string, second = 0, signature = id): PoolTrade {
  return { id, signature, occurredAt: `2026-01-01T00:00:${String(second).padStart(2, '0')}Z`, dex: null, poolAddress: null,
    tokenIn: { mint: 'input', amount: '1' }, tokenOut: { mint: 'output', amount: '1' }, reportedVolumeUsd: '1000' };
}
export function available(trade: PoolTrade, gapBps = '24.2'): AnalysisResult {
  return { trade, analysis: { status: 'available', gapBps, methodology: 'prior_pool_1m_close_v1', direction: 'buy_base',
    baseMint: 'output', quoteMint: 'input', executedPrice: '1', referencePrice: '1', referenceAt: trade.occurredAt, referenceAgeSec: 0 } };
}
export function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
export async function flush() { for (let i = 0; i < 12; i++) await Promise.resolve(); }

import type { components, operations } from '../../lib/api/schema';
import type { ApiError } from '../../lib/api/errors';

export type PoolTrade = components['schemas']['PoolTrade'];
export type WalletTrades = components['schemas']['WalletTrades'];
export type AvailableAnalysis = components['schemas']['AvailableAnalysis'];
export type UnavailableAnalysis = components['schemas']['UnavailableAnalysis'];
export type AnalysisResult = operations['analyzePoolTrade']['responses'][200]['content']['application/json'];
export type LoadState<T> =
  | { status: 'idle' | 'loading' }
  | { status: 'error'; error: ApiError }
  | { status: 'success'; data: T };

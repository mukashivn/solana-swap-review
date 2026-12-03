import { z } from 'zod';
import { ApiError, type Handler } from '../app';
import { computeBenchmark, tradeUnixSeconds, unavailable } from '../domain/benchmark';
import { tradeIdSchema } from '../domain/normalize';
import type { MarketDataProvider } from '../providers/types';
import { upstreamApiError, walletAddressSchema, type WalletTradeLookup } from './walletTrades';

const analysisRequest = z.strictObject({ walletAddress: walletAddressSchema, tradeId: tradeIdSchema });

export function createTradeAnalysisHandler(lookup: WalletTradeLookup, provider: MarketDataProvider, { orientationVerified }: { orientationVerified: boolean }): Handler {
  return async (body, scope) => {
    const parsed = analysisRequest.safeParse(body);
    if (!parsed.success) throw new ApiError('INVALID_REQUEST');
    const { walletAddress, tradeId } = parsed.data;
    const trade = await lookup.resolve(walletAddress, tradeId, scope);
    let raw: unknown;
    let marketFailure = false;
    if (trade.poolAddress && orientationVerified) {
      scope.signal.throwIfAborted();
      scope.upstreamCalls++;
      scope.deadlineFallback = () => {
        scope.analysisOutcome = 'unavailable';
        return { trade, analysis: unavailable('MARKET_DATA_UNAVAILABLE') };
      };
      try {
        raw = await provider.poolOhlcv(trade.poolAddress, tradeUnixSeconds(trade), scope.signal);
        scope.signal.throwIfAborted();
      } catch (error) {
        scope.signal.throwIfAborted();
        const upstream = upstreamApiError(error);
        if (!upstream) throw error;
        if (upstream.code === 'SERVICE_UNAVAILABLE') throw upstream;
        marketFailure = true;
      }
    }
    const analysis = marketFailure ? unavailable('MARKET_DATA_UNAVAILABLE') : computeBenchmark(trade, raw, orientationVerified);
    scope.analysisOutcome = analysis.status;
    return { trade, analysis };
  };
}

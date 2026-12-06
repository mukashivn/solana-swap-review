import type { PoolTrade } from '../types';

/** Extracts the exact sold and received mints from a single trade leg. */
export function legSoldReceivedMints(trade: Pick<PoolTrade, 'tokenIn' | 'tokenOut'>): {
  sellMint: string;
  buyMint: string;
} {
  return {
    sellMint: trade.tokenIn.mint,
    buyMint: trade.tokenOut.mint,
  };
}

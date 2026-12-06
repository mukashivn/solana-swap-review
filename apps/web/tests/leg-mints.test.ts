import { describe, expect, it } from 'vitest';
import { legSoldReceivedMints } from '../src/features/wallet-review/utils/legMints';
import type { PoolTrade } from '../src/features/wallet-review/types';

describe('legSoldReceivedMints', () => {
  it('returns the exact sold (tokenIn) and received (tokenOut) mints including symbol-less tokens', () => {
    const unknownMint = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
    const trade: PoolTrade = {
      id: 'leg-1',
      signature: '1'.repeat(64),
      occurredAt: '2026-01-01T00:00:00.000Z',
      poolAddress: 'Pool1111111111111111111111111111111111111111',
      dex: 'Orca',
      tokenIn: { mint: unknownMint, amount: '50' },
      tokenOut: { mint: 'So11111111111111111111111111111111111111112', amount: '1' },
      reportedVolumeUsd: null,
    };

    expect(legSoldReceivedMints(trade)).toEqual({
      sellMint: unknownMint,
      buyMint: 'So11111111111111111111111111111111111111112',
    });
  });
});

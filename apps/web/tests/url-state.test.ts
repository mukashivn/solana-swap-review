import { describe, expect, it } from 'vitest';
import { parseHomeUrl, serializeHomeUrl } from '../src/lib/urlState';

const SOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const UNKNOWN = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';

describe('urlState', () => {
  it('defaults unknown or missing tab to wallet', () => {
    expect(parseHomeUrl('')).toEqual({ tab: 'wallet' });
    expect(parseHomeUrl('?tab=other')).toEqual({ tab: 'wallet' });
  });

  it('parses compare tab with valid distinct mints including symbol-less tokens and optional window', () => {
    expect(parseHomeUrl(`?tab=compare&sellMint=${SOL}&buyMint=${UNKNOWN}&window=60`)).toEqual({
      tab: 'compare',
      sellMint: SOL,
      buyMint: UNKNOWN,
      window: 60,
    });
    expect(parseHomeUrl(`?tab=compare&sellMint=${SOL}&buyMint=${USDC}`)).toEqual({
      tab: 'compare',
      sellMint: SOL,
      buyMint: USDC,
    });
  });

  it('drops invalid or identical mints with a visible hint and ignores invalid window', () => {
    expect(parseHomeUrl(`?tab=compare&sellMint=not-base58&buyMint=${USDC}&window=99`)).toEqual({
      tab: 'compare',
      buyMint: USDC,
      hint: 'Ignored invalid token mint in URL.',
    });
    expect(parseHomeUrl(`?tab=compare&sellMint=${SOL}&buyMint=${SOL}`)).toEqual({
      tab: 'compare',
      hint: 'Sell and buy tokens in URL must be different.',
    });
  });

  it('serializes cleanly without losing state', () => {
    expect(serializeHomeUrl({ tab: 'wallet' })).toBe('/');
    expect(serializeHomeUrl({ tab: 'compare', sellMint: SOL, buyMint: USDC, window: 60 })).toBe(
      `/?tab=compare&sellMint=${SOL}&buyMint=${USDC}&window=60`,
    );
    expect(serializeHomeUrl({ tab: 'wallet', tradeId: 'row/1' })).toBe('/?tab=wallet&trade=row%2F1');
  });
});

import { describe, expect, it } from 'vitest';
import bs58 from 'bs58';
import { getExampleWallet, isSolanaAddress, shortenAddress } from '../src/features/wallet-review/utils/address';

const wallet = bs58.encode(Uint8Array.from({ length: 32 }, (_, index) => index + 66));

describe('public wallet addresses', () => {
  it('requires exactly 32 decoded Base58 bytes', () => {
    expect(isSolanaAddress(wallet)).toBe(true);
    expect(isSolanaAddress('11111111111111111111111111111111')).toBe(true);
    expect(isSolanaAddress(bs58.encode(new Uint8Array(31)))).toBe(false);
    expect(isSolanaAddress(bs58.encode(new Uint8Array(33)))).toBe(false);
    expect(isSolanaAddress('0' + wallet.slice(1))).toBe(false);
  });

  it('shortens only long identifiers without normalizing case', () => {
    expect(shortenAddress('7xKXABCabcd9b2P')).toBe('7xKX...9b2P');
    expect(shortenAddress('aBcD')).toBe('aBcD');
  });

  it('only exposes the example control for a valid configured wallet', () => {
    expect(getExampleWallet(undefined)).toBeUndefined();
    expect(getExampleWallet('  ')).toBeUndefined();
    expect(getExampleWallet('not-a-wallet')).toBeUndefined();
    expect(getExampleWallet(` ${wallet} `)).toBe(wallet);
  });
});

import bs58 from 'bs58';
import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { IsolateCache, makeEnvKey } from '../../src/cache/isolateCache';
import { getLiveApiKey } from '../../src/config';
import { isAddress, isSignature } from '../../src/domain/base58';
import { parseDecimal, parseNumericDecimal, parsePositiveDecimal, serializeDecimal } from '../../src/domain/decimal';

function base58(bytes: number) {
  return bs58.encode(new Uint8Array(bytes).fill(160));
}

describe('Base58 validation', () => {
  it('requires a case-sensitive alphabet and an exact decoded length', () => {
    expect(isAddress(base58(32))).toBe(true);
    expect(isAddress(base58(31))).toBe(false);
    expect(isAddress('1'.repeat(31) + 'L')).toBe(true);
    expect(isAddress('1'.repeat(31) + 'l')).toBe(false);
    expect(isAddress(base58(32) + '\n')).toBe(false);
    expect(isAddress(undefined)).toBe(false);
    expect(isSignature(base58(64))).toBe(true);
    expect(isSignature(base58(63))).toBe(false);
    expect(isSignature(base58(32))).toBe(false);
  });
});

describe('decimal validation', () => {
  it('parses exact plain strings and rejects exponent, nonfinite and oversized inputs', () => {
    const exact = '12345678901234567890123456.00000000000000001';
    expect(serializeDecimal(parseDecimal(exact)!)).toBe(exact);
    expect(parseDecimal('1'.repeat(80))).not.toBeNull();
    for (const invalid of ['1'.repeat(81), '1e-9', 'Infinity', 'NaN', '.1', '1.', '+1', '1\n', 1]) {
      expect(parseDecimal(invalid)).toBeNull();
    }
  });

  it('requires strictly positive amounts and emits bounded, nonexponential output', () => {
    expect(parsePositiveDecimal('0')).toBeNull();
    expect(parsePositiveDecimal('-0')).toBeNull();
    expect(parsePositiveDecimal('-1')).toBeNull();
    expect(parsePositiveDecimal('0.01')?.eq('0.01')).toBe(true);
    expect(serializeDecimal(new Decimal('-0'))).toBe('0');
    expect(serializeDecimal(new Decimal('1e-9'))).toBe('0.000000001');
    expect(serializeDecimal(new Decimal('1e80'))).toBeNull();
    expect(serializeDecimal(new Decimal('1e-100000000'))).toBeNull();
    expect(serializeDecimal(new Decimal('NaN'))).toBeNull();
  });

  it('accepts finite OHLCV numbers separately without silently accepting unsafe integers', () => {
    expect(serializeDecimal(parseNumericDecimal(1e-12)!)).toBe('0.000000000001');
    expect(parseNumericDecimal('1e-12')).toBeNull();
    expect(parseNumericDecimal(Infinity)).toBeNull();
    expect(parseNumericDecimal(Number.MAX_SAFE_INTEGER + 1)).toBeNull();
  });
});

describe('live configuration', () => {
  it('requires the exact opt-in flag and an actual key binding', () => {
    expect(getLiveApiKey({ LIVE_ANALYSIS_ENABLED: 'TRUE', COINGECKO_API_KEY: 'example-key' })).toBeNull();
    expect(getLiveApiKey({ LIVE_ANALYSIS_ENABLED: 'true' })).toBeNull();
    for (const key of ['', '   ', 'example\nkey', 'replace_with_analyst_key']) {
      expect(getLiveApiKey({ LIVE_ANALYSIS_ENABLED: 'true', COINGECKO_API_KEY: key })).toBeNull();
    }
    expect(getLiveApiKey({ LIVE_ANALYSIS_ENABLED: 'true', COINGECKO_API_KEY: 'example-key' })).toBe('example-key');
  });

  it('does not inspect credentials when live analysis is off', () => {
    expect(getLiveApiKey({
      LIVE_ANALYSIS_ENABLED: 'false',
      get COINGECKO_API_KEY(): string { throw new Error('unexpected key access'); },
    })).toBeNull();
  });
});

describe('per-isolate cache', () => {
  const live = makeEnvKey(true, 'coingecko');
  const synthetic = makeEnvKey(true, 'synthetic');
  const walletAddress = base58(32);

  it('separates provider modes and expires at exactly 30 seconds without extending on read', () => {
    const cache = new IsolateCache<{ asOf: number }>();
    expect(live).toBe('true:coingecko');
    cache.set(live, walletAddress, { asOf: 100 }, 100, true);
    expect(cache.get(synthetic, walletAddress, 100)).toBeUndefined();
    expect(cache.get(live, walletAddress, 30_099)).toEqual({ response: { asOf: 100 }, cachedAtMs: 100, hadPartialSearch: true });
    expect(cache.get(live, walletAddress, 30_100)).toBeUndefined();
  });

  it('evicts the least recently used entry at the 200-entry cap', () => {
    const cache = new IsolateCache<number>();
    const walletAt = (index: number) => bs58.encode(new Uint8Array(32).fill(index));
    for (let index = 0; index < 200; index++) cache.set(live, walletAt(index), index, 100);
    expect(cache.get(live, walletAt(0), 100)?.response).toBe(0);
    cache.set(live, walletAt(200), 200, 100);
    expect(cache.get(live, walletAt(1), 100)).toBeUndefined();
    expect(cache.get(live, walletAt(0), 100)?.response).toBe(0);
    expect(cache.get(live, walletAt(200), 100)?.response).toBe(200);
  });
});

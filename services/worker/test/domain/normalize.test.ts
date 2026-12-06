import bs58 from 'bs58';
import { describe, expect, it } from 'vitest';
import { UpstreamSchemaError } from '../../src/providers/types';
import { normalizeWalletPage, buildWalletTrades } from '../../src/domain/normalize';

const address = (byte: number, size = 32) => bs58.encode(new Uint8Array(size).fill(byte));
const wallet = address(1);
const timestamp = '2026-01-01T01:00:00+01:00';
const asOf = '2026-01-02T00:00:00.000Z';
const signature = address(4, 64);
const row = (id: string, overrides: Record<string, unknown> = {}) => ({ id, attributes: {
  tx_hash: signature, block_timestamp: timestamp, pool_address: address(5), pool_dex: ' Test DEX ',
  from_token_address: address(2), to_token_address: address(3),
  from_token_amount: '1.2', to_token_amount: '2', volume_in_usd: '3.4', ...overrides,
} });

function result(data: unknown[], cursor?: string, partial = false) {
  return buildWalletTrades(wallet, asOf, [normalizeWalletPage({ data, meta: { next_cursor: cursor } }, 100)], partial);
}

describe('wallet trade normalization', () => {
  it('maps provider attributes to contract fields and normalizes timestamp and venue', () => {
    expect(result([row('opaque/id?')])).toEqual({ walletAddress: wallet, network: 'solana', trades: [{
      id: 'opaque/id?', signature, occurredAt: '2026-01-01T00:00:00.000Z', poolAddress: address(5), dex: 'Test DEX',
      tokenIn: { mint: address(2), amount: '1.2' }, tokenOut: { mint: address(3), amount: '2' }, reportedVolumeUsd: '3.4',
    }], coverage: { source: 'coingecko_wallet_trades', lookbackDays: 7, asOf, capped: false, warnings: [] } });
  });

  it('retains no-pool rows and nulls unsupported optional fields', () => {
    expect(result([row('no-pool', { pool_address: address(5, 31), pool_dex: ' ', volume_in_usd: '-1' })]).trades[0])
      .toMatchObject({ poolAddress: null, dex: null, reportedVolumeUsd: null });
    expect(result([row('long-dex', { pool_dex: ` ${'A'.repeat(130)} ` })]).trades[0]?.dex).toBe('A'.repeat(100));
  });

  it('skips invalid rows but keeps max-length opaque IDs and decimal amounts', () => {
    const valid = row('v'.repeat(240), { from_token_amount: '1'.repeat(80) });
    const invalid = [row('', {}), row('x'.repeat(241)), row('bad-sig', { tx_hash: address(4, 63) }),
      row('bad-mint', { to_token_address: address(3, 31) }), row('same-mint', { to_token_address: address(2) }),
      row('bad-decimal', { from_token_amount: '1'.repeat(81) }), row('zero', { from_token_amount: '0' }),
      row('anomaly', { is_anomalous: true }), row('bad-time', { block_timestamp: '2026-02-30T00:00:00Z' })];
    expect(result([valid, ...invalid]).trades.map(trade => trade.id)).toEqual([valid.id]);
    expect(result([valid, ...invalid]).coverage.warnings).toEqual(['ROWS_SKIPPED']);
  });

  it('keeps first valid duplicate, preserves distinct same-signature legs and sorts by time then UTF-16 ID', () => {
    const trades = result([row('a'), row('Z'), row('a', { from_token_amount: '99' }),
      row('older', { block_timestamp: '2025-12-31T23:59:59Z' })]).trades;
    expect(trades.map(({ id, signature: hash, tokenIn }) => [id, hash, tokenIn.amount])).toEqual([
      ['Z', signature, '1.2'], ['a', signature, '1.2'], ['older', signature, '1.2'],
    ]);
  });

  it('caps after deduplication or when a continuation is unread, and keeps warnings unique', () => {
    const rows = Array.from({ length: 31 }, (_, i) => row(String(i).padStart(2, '0')));
    expect(result(rows.slice(0, 30)).coverage.capped).toBe(false);
    expect(result(rows).trades).toHaveLength(30);
    expect(result(rows).coverage.capped).toBe(true);
    expect(result([row('one'), null, null], 'opaque-cursor', true).coverage).toMatchObject({
      capped: true, warnings: ['ROWS_SKIPPED', 'SEARCH_PARTIAL'],
    });
  });

  it('rejects malformed envelopes and nonempty all-unusable data but accepts genuine empty data', () => {
    expect(() => normalizeWalletPage({ data: {} }, 100)).toThrow();
    expect(() => normalizeWalletPage({ data: [], meta: { next_cursor: false } }, 100)).toThrow();
    expect(() => result([null, row('bad', { tx_hash: 'bad' })])).toThrow(UpstreamSchemaError);
    expect(result([]).trades).toEqual([]);
  });
});

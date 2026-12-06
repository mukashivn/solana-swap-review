import { z } from 'zod';
import type { components } from '../../../../apps/web/src/lib/api/schema';
import { UpstreamSchemaError } from '../providers/types';
import { isAddress, isSignature } from './base58';
import { parsePositiveDecimal, serializeDecimal } from './decimal';

export type WalletTrades = components['schemas']['WalletTrades'];
export type PoolTrade = components['schemas']['PoolTrade'];
export const RAW_ROW_LIMIT = 100;
export const TRADE_LIMIT = 30;
export const tradeIdSchema = z.string().min(1).max(240);
export const walletAddressSchema = z.custom<string>(isAddress);
export const analysisRequestSchema = z.strictObject({ walletAddress: walletAddressSchema, tradeId: tradeIdSchema });
export const poolComparisonRequestSchema = z.strictObject({
  walletAddress: walletAddressSchema,
  tradeId: tradeIdSchema,
  comparisonVersion: z.union([z.literal(1), z.literal(2)]).optional(),
});
const wireTime = z.iso.datetime({ offset: true });

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function positiveAmount(value: unknown): string | null {
  const decimal = parsePositiveDecimal(value);
  return decimal && serializeDecimal(decimal);
}

function toUtc(value: unknown): string | null {
  const stamp = wireTime.safeParse(value);
  if (!stamp.success) return null;
  const ms = Date.parse(stamp.data);
  if (!Number.isFinite(ms)) return null;
  const canonical = new Date(ms).toISOString();
  return canonical.length === 24 ? canonical : null;
}

function normalizeRow(row: unknown): PoolTrade | undefined {
  const resource = asRecord(row);
  const attrs = asRecord(resource?.attributes);
  const id = tradeIdSchema.safeParse(resource?.id);
  if (!attrs || !id.success || attrs.is_anomalous === true || attrs.anomalous === true) return undefined;

  const { tx_hash, pool_address, pool_dex, from_token_address, to_token_address } = attrs;
  const occurredAt = toUtc(attrs.block_timestamp);
  const input = positiveAmount(attrs.from_token_amount);
  const output = positiveAmount(attrs.to_token_amount);
  if (!isSignature(tx_hash) || !occurredAt || !input || !output || !isAddress(from_token_address)
    || !isAddress(to_token_address) || from_token_address === to_token_address) return undefined;

  return {
    id: id.data, signature: tx_hash, occurredAt,
    poolAddress: isAddress(pool_address) ? pool_address : null,
    dex: typeof pool_dex === 'string' ? pool_dex.trim().slice(0, 100) || null : null,
    tokenIn: { mint: from_token_address, amount: input },
    tokenOut: { mint: to_token_address, amount: output },
    reportedVolumeUsd: positiveAmount(attrs.volume_in_usd),
  };
}

export type WalletPage = {
  trades: PoolTrade[];
  cursor?: string;
  rawCount: number;
  truncated: boolean;
  skipped: boolean;
};

export function normalizeWalletPage(raw: unknown, rowBudget = RAW_ROW_LIMIT): WalletPage {
  const envelope = asRecord(raw);
  const meta = asRecord(envelope?.meta);
  const next = meta?.next_cursor;
  if (!Array.isArray(envelope?.data) || (envelope.meta !== undefined && !meta)
    || (next !== undefined && next !== null && typeof next !== 'string')) {
    throw new UpstreamSchemaError();
  }
  const rows = envelope.data.slice(0, rowBudget);
  const trades: PoolTrade[] = [];
  for (const row of rows) {
    const trade = normalizeRow(row);
    if (trade) trades.push(trade);
  }
  if (rows.length > 0 && trades.length === 0) throw new UpstreamSchemaError();
  return { trades, cursor: next || undefined, rawCount: rows.length,
    skipped: trades.length < rows.length, truncated: envelope.data.length > rows.length };
}

export function buildWalletTrades(walletAddress: string, asOf: string, pages: WalletPage[], partial: boolean): WalletTrades {
  const unique = new Map<string, PoolTrade>();
  for (const page of pages) {
    for (const trade of page.trades) if (!unique.has(trade.id)) unique.set(trade.id, trade);
  }
  const warnings: WalletTrades['coverage']['warnings'] = [];
  if (pages.some((page) => page.skipped)) warnings.push('ROWS_SKIPPED');
  if (partial) warnings.push('SEARCH_PARTIAL');
  const trades = [...unique.values()].sort((a, b) => a.occurredAt === b.occurredAt
    ? a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    : a.occurredAt > b.occurredAt ? -1 : 1);
  return {
    walletAddress, network: 'solana', trades: trades.slice(0, TRADE_LIMIT),
    coverage: { source: 'coingecko_wallet_trades', lookbackDays: 7, asOf, warnings,
      capped: trades.length > TRADE_LIMIT || Boolean(pages.at(-1)?.cursor) || pages.some((page) => page.truncated) },
  };
}

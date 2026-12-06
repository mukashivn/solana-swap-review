import { isCuratedMint } from './curatedTokens';
import { asRecord, type PoolTrade } from './normalize';

/** Provider-supplied display text for one exact mint. Display only: never used for matching or analysis. */
export type TokenLabel = { mint: string; symbol: string | null; name: string | null; source: 'provider' };

export const SYMBOL_MAX = 24;
export const NAME_MAX = 64;
export const LABELS_PER_RESPONSE = 30;
export const LABELS_PER_LIST = 60;

// Control characters, zero-width and bidi override/isolate characters.
const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

/** Plain bounded text, or null when nothing readable remains. */
export function sanitizeLabelText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\t\n\r]/g, ' ').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  return Array.from(cleaned).slice(0, max).join('').trim() || null;
}

type Row = { mint: string; symbol: string | null; name: string | null };

function readRow(item: unknown, wantedType: string | null): Row | undefined {
  const entry = asRecord(item);
  const attributes = asRecord(entry?.attributes);
  if (!entry || !attributes || (wantedType && entry.type !== wantedType)) return undefined;
  const mint = attributes.address;
  if (typeof mint !== 'string' || !mint) return undefined;
  return { mint, symbol: sanitizeLabelText(attributes.symbol, SYMBOL_MAX), name: sanitizeLabelText(attributes.name, NAME_MAX) };
}

/** Groups rows by mint; a mint listed twice with different text is ambiguous and dropped. */
function toLabels(rows: readonly Row[], accept: (mint: string) => boolean): Map<string, TokenLabel> {
  const seen = new Map<string, Row | 'ambiguous'>();
  for (const row of rows) {
    if (!accept(row.mint)) continue;
    const prior = seen.get(row.mint);
    if (!prior) seen.set(row.mint, row);
    else if (prior === 'ambiguous' || prior.symbol !== row.symbol || prior.name !== row.name) seen.set(row.mint, 'ambiguous');
  }
  const labels = new Map<string, TokenLabel>();
  for (const [mint, row] of seen) {
    if (row === 'ambiguous' || (!row.symbol && !row.name)) continue;
    labels.set(mint, { mint, symbol: row.symbol, name: row.name, source: 'provider' });
  }
  return labels;
}

/** Reads a `/tokens/multi` payload. Only requested mints; extra fields (prices, images) never survive. */
export function parseMultiTokens(
  raw: unknown,
  requested: ReadonlySet<string>,
): { labels: TokenLabel[]; omitted: string[] } | null {
  const envelope = asRecord(raw);
  if (!envelope || !Array.isArray(envelope.data)) return null;
  const rows = envelope.data.map((item) => readRow(item, 'token')).filter((row): row is Row => row !== undefined);
  const found = toLabels(rows, (mint) => requested.has(mint));
  return { labels: [...found.values()], omitted: [...requested].filter((mint) => !found.has(mint)) };
}

/** Labels already present in a discovery page's `included` tokens: no extra upstream call. */
export function tokenLabelsFromIncluded(raw: unknown): TokenLabel[] {
  const envelope = asRecord(raw);
  if (!envelope || !Array.isArray(envelope.included)) return [];
  const rows = envelope.included.slice(0, 200).map((item) => readRow(item, 'token')).filter((row): row is Row => row !== undefined);
  return [...toLabels(rows, () => true).values()].slice(0, LABELS_PER_LIST);
}

/**
 * Mints worth a provider label: first 30 distinct non-curated mints by displayed row order,
 * sell side then buy side of each row.
 */
export function selectLabelMints(trades: readonly Pick<PoolTrade, 'tokenIn' | 'tokenOut'>[]): string[] {
  const selected: string[] = [];
  const seen = new Set<string>();
  for (const trade of trades) {
    for (const { mint } of [trade.tokenIn, trade.tokenOut]) {
      if (selected.length >= LABELS_PER_RESPONSE) return selected;
      if (seen.has(mint) || isCuratedMint(mint)) continue;
      seen.add(mint);
      selected.push(mint);
    }
  }
  return selected;
}

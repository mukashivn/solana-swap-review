import bs58 from 'bs58';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TokenLabelsProvider } from '../src/features/wallet-review/components/TokenName';
import { TradeList } from '../src/features/wallet-review/components/TradeList';
import { ProvenancePanel } from '../src/features/wallet-review/components/ProvenancePanel';
import {
  ATTEMPT_CAP, LabelStore, TAB_LABEL_CAP, parseProviderLabels, selectColdMints,
} from '../src/features/wallet-review/utils/labelStore';
import { describeToken, tokenLabel, type ProviderLabels } from '../src/features/wallet-review/utils/tokenMetadata';
import type { PoolTrade, WalletTrades } from '../src/features/wallet-review/types';

const key = (seed: number) => bs58.encode(new Uint8Array(32).fill(seed));
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const WETH = '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs';
const short = (mint: string) => `${mint.slice(0, 4)}...${mint.slice(-4)}`;
const HOUR = 3_600_000;

function trade(id: string, sell: string, buy: string): PoolTrade {
  return {
    id, signature: key(200), occurredAt: '2026-01-01T00:00:00Z', dex: 'Orca', poolAddress: null,
    tokenIn: { mint: sell, amount: '1.5' }, tokenOut: { mint: buy, amount: '250' }, reportedVolumeUsd: null,
  };
}
const list = (...trades: PoolTrade[]): WalletTrades => ({
  walletAddress: key(1), network: 'solana', trades,
  coverage: { source: 'coingecko_wallet_trades', lookbackDays: 7, asOf: '2026-01-01T00:00:10Z', capped: false, warnings: [] },
});
const labelsOf = (entries: [string, string | null, string | null][]): ProviderLabels =>
  new Map(entries.map(([mint, symbol, name]) => [mint, { symbol, name }]));
const noop = () => {};
const renderList = (data: WalletTrades, labels: ProviderLabels) => renderToStaticMarkup(
  <TokenLabelsProvider value={labels}>
    <TradeList data={data} inspected={new Map()} onSelect={noop} />
  </TokenLabelsProvider>,
);

describe('token display states (T020, T029)', () => {
  const FOREIGN = key(50);

  it('shows three distinct states: curated, provider (with shortened mint) and unknown', () => {
    expect(describeToken(USDC)).toEqual({ kind: 'curated', text: 'USDC' });
    expect(describeToken(FOREIGN, labelsOf([[FOREIGN, 'FOO', 'Foo Coin']]))).toMatchObject({
      kind: 'provider', text: `FOO · ${short(FOREIGN)}`,
    });
    expect(describeToken(FOREIGN)).toEqual({ kind: 'unknown', text: `Unknown token · ${short(FOREIGN)}` });
  });

  it('never lets a provider label override a curated mint, and shows an impostor symbol only next to its own mint', () => {
    expect(tokenLabel(USDC, labelsOf([[USDC, 'SCAM', 'Fake']]))).toBe('USDC');
    const impostor = describeToken(FOREIGN, labelsOf([[FOREIGN, 'USDC', 'USD Coin']]));
    expect(impostor.kind).toBe('provider');
    expect(impostor.text).toBe(`USDC · ${short(FOREIGN)}`);
    const html = renderList(list(trade('a', FOREIGN, WETH)), labelsOf([[FOREIGN, 'USDC', 'USD Coin']]));
    expect(html).toContain(`USDC · ${short(FOREIGN)}`);
    expect(html).toContain('provider-supplied name, not verified');
  });

  it('renders provider text as plain escaped text', () => {
    const html = renderList(list(trade('a', FOREIGN, WETH)), labelsOf([[FOREIGN, '<img src=x onerror=alert(1)>', null]]));
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });

  it('states what was sold and received, and explains the percentage reference without fee or profit claims', () => {
    const html = renderList(list(trade('a', FOREIGN, WETH)), labelsOf([]));
    expect(html).toMatch(/Sold<\/span> 1\.5 Unknown token/);
    expect(html).toMatch(/Received<\/span> 250 WETH/);
    expect(html).toMatch(/same pool(?:&#x27;|')s prior close/);
    expect(html).toMatch(/not a fee, profit or loss/);
  });

  it('keeps full mint copy for every non-curated token, named or not, and keeps Inspect usable', () => {
    const named = key(51);
    const html = renderList(list(trade('a', FOREIGN, named), trade('b', USDC, WETH)), labelsOf([[named, 'NAMED', 'Named']]));
    expect(html).toContain('Copy token mint addresses (2)');
    expect(html).toContain(`aria-label="Copy mint ${short(FOREIGN)}"`);
    expect(html).toContain(`aria-label="Copy mint ${short(named)}"`);
    expect(html).toContain('Inspect →');
    expect(html.match(/role="option"/g)).toHaveLength(2);
  });

  it('keeps row order and identity identical with and without labels', () => {
    const data = list(trade('a', FOREIGN, WETH), trade('b', USDC, key(52)));
    const ids = (html: string) => [...html.matchAll(/role="option"/g)].length;
    expect(ids(renderList(data, labelsOf([])))).toBe(ids(renderList(data, labelsOf([[FOREIGN, 'X', null]]))));
  });

  it('shows a provider name and a copyable full mint in evidence', () => {
    const html = renderToStaticMarkup(
      <TokenLabelsProvider value={labelsOf([[FOREIGN, 'FOO', null]])}>
        <ProvenancePanel trade={trade('a', FOREIGN, USDC)} />
      </TokenLabelsProvider>,
    );
    expect(html).toContain(`FOO · ${short(FOREIGN)}`);
    expect(html).toContain('aria-label="Copy input token mint"');
  });
});

describe('client label parsing and tab memory (T020, T028)', () => {
  it('drops invalid entries, strips invisible text and bounds length', () => {
    const good = key(60);
    const parsed = parseProviderLabels([
      { mint: good, symbol: 'A\u202EB\u200B', name: 'x'.repeat(100), source: 'provider' },
      { mint: 'not-a-mint', symbol: 'BAD', name: null, source: 'provider' },
      { mint: key(61), symbol: 'WRONG', name: null, source: 'other' },
      { mint: key(62), symbol: null, name: null, source: 'provider' },
      42, null,
    ], 60);
    expect([...parsed.keys()]).toEqual([good]);
    expect(parsed.get(good)).toEqual({ symbol: 'AB', name: 'x'.repeat(64) });
    expect(parseProviderLabels('nope', 60).size).toBe(0);
  });

  it('selects at most 30 distinct non-curated mints, sell then buy, skipping known labels', () => {
    const trades = Array.from({ length: 40 }, (_, i) => trade(`t${i}`, key(70 + i), i % 2 ? USDC : key(120 + i)));
    const cold = selectColdMints(trades, labelsOf([]));
    expect(cold).toHaveLength(30);
    expect(new Set(cold).size).toBe(30);
    expect(cold).not.toContain(USDC);
    expect(cold[0]).toBe(key(70));
    expect(selectColdMints(trades.slice(0, 1), labelsOf([[key(70), 'K', null]]))).toEqual([key(120)]);
  });

  it('keeps at most 250 labels for at most one hour', () => {
    const store = new LabelStore();
    const all = new Map(Array.from({ length: TAB_LABEL_CAP + 20 }, (_, i) => [`m${i}`, { symbol: `S${i}`, name: null }] as const));
    store.merge(all, 0);
    expect(store.snapshot(1).size).toBe(TAB_LABEL_CAP);
    expect(store.snapshot(1).has('m0')).toBe(false);
    expect(store.snapshot(HOUR - 1).size).toBe(TAB_LABEL_CAP);
    expect(store.snapshot(HOUR).size).toBe(0);
  });

  it('dedupes the same mint set for 5 minutes, regardless of order, and caps remembered attempts at 100', () => {
    const store = new LabelStore();
    expect(store.claimAttempt(['a', 'b'], 0)).toBe(true);
    expect(store.claimAttempt(['b', 'a'], 299_999)).toBe(false);
    expect(store.claimAttempt(['a', 'b'], 300_000)).toBe(true);
    for (let i = 0; i < ATTEMPT_CAP + 5; i++) expect(store.claimAttempt([`x${i}`], 400_000)).toBe(true);
    expect(store.claimAttempt(['x0'], 400_001)).toBe(true); // evicted, so claimable again
    expect(store.claimAttempt([`x${ATTEMPT_CAP + 4}`], 400_002)).toBe(false);
  });

  it('never persists labels in durable browser storage', async () => {
    const { readFileSync } = await import('node:fs');
    for (const file of ['utils/labelStore.ts', 'hooks/useWalletReview.ts', 'utils/tokenMetadata.ts']) {
      const source = readFileSync(new URL(`../src/features/wallet-review/${file}`, import.meta.url), 'utf8');
      expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
    }
  });
});

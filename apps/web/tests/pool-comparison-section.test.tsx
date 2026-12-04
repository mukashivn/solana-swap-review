import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TradeDetail } from '../src/features/wallet-review/components/TradeDetail';
import type { AnalysisResult, LoadState } from '../src/features/wallet-review/types';
import { ApiError } from '../src/lib/api/errors';

const action = 'Compare with another pool of the same pair';
const signature = 'fixture-signature';
const actualAddress = 'ActualPool11111111111111111111111111111111';
const peerAddress = 'PeerPool2222222222222222222222222222222222';
const referenceAt = '2026-02-03T03:04:00Z';
const detail: LoadState<AnalysisResult> = { status: 'success', data: {
  trade: { id: 'fixture-trade', signature, occurredAt: '2026-02-03T03:04:55Z', poolAddress: actualAddress,
    dex: 'Actual DEX', tokenIn: { mint: 'QuoteMint', amount: '10.1' }, tokenOut: { mint: 'BaseMint', amount: '1' }, reportedVolumeUsd: '100' },
  analysis: { status: 'available', methodology: 'prior_pool_1m_close_v1', direction: 'buy_base', baseMint: 'BaseMint', quoteMint: 'QuoteMint',
    executedPrice: '10.1', referencePrice: '10', referenceAt, referenceAgeSec: 55, gapBps: '100' },
} };
const available = {
  status: 'available', methodology: 'same_pair_prior_close_v1', direction: 'buy_base', baseMint: 'BaseMint', quoteMint: 'QuoteMint',
  referenceAt, executedPrice: '10.1', actualPool: { poolAddress: actualAddress, dex: 'Actual DEX', close: '10' },
  peerPool: { poolAddress: peerAddress, dex: 'Peer DEX', close: '10.2' }, gapVsActualBps: '100', gapVsPeerBps: '-98.0392156862745', poolCloseDiffBps: '-196.078431372549',
} as const;
const noop = () => {};
const props = { trade: detail.data.trade, detail, onBack: noop, onRetry: noop, onRefresh: noop };
const comparisonSuccess = { status: 'success', data: { trade: detail.data.trade, comparison: available } } as const;

type DetailProps = Parameters<typeof TradeDetail>[0];
function render(state: NonNullable<DetailProps['poolComparison']>['state'], detailOverride: LoadState<AnalysisResult> = detail) {
  return renderToStaticMarkup(<TradeDetail {...props} detail={detailOverride} poolComparison={{ state, onCompare: noop }} />);
}
function section(html: string) {
  const match = html.match(/<section\b[^>]*class="[^"]*pool-comparison[^"]*"[^>]*>[\s\S]*?<\/section>/);
  expect(match, 'comparison section should be present').not.toBeNull();
  return match![0];
}

it('gates the explicit keyboard-operable action on the flag and an available detail benchmark', () => {
  expect(renderToStaticMarkup(<TradeDetail {...props} />)).not.toContain(action);
  expect(render({ status: 'idle' }, { status: 'loading' })).not.toContain(action);
  expect(render({ status: 'idle' }, { status: 'success', data: {
    trade: detail.data.trade, analysis: { status: 'unavailable', reason: 'NO_POOL' },
  } })).not.toContain(action);
  const idle = render({ status: 'idle' });
  expect(idle).toMatch(new RegExp(`<button[^>]+type="button"[^>]*>${action}</button>`));
  expect(idle).toContain('Checks up to two other pools trading this exact pair at the same minute.');
  expect(idle.indexOf(action)).toBeGreaterThan(idle.indexOf('Estimated vs prior pool close'));
});

it.each(['queued', 'loading'] as const)('disables the submit action during %s and announces progress politely', (status) => {
  const html = section(render({ status }));
  expect(html).toMatch(new RegExp(`<button[^>]+disabled=""[^>]*>${action}</button>`));
  expect(html).toMatch(/role="status"[^>]*aria-live="polite"[^>]*>Comparing pools…/);
});

it('shows one shared unit, three prices and their signed gaps without money figures', () => {
  const html = section(render(comparisonSuccess));
  expect(html).toContain('Same-pair comparison · one peer pool');
  expect(html).toMatch(/Your execution price<\/dt>.*?>10\.1<\/dd>/);
  expect(html).toMatch(/This pool(?:&#x27;|’)s prior close<\/dt>.*?>10<\/dd>/);
  expect(html).toMatch(/Peer pool prior close<\/dt>.*?>10\.2<\/dd>/);
  expect(html).toContain('+100.0 bps');
  expect(html).toContain('1.00% worse');
  expect(html).toContain('-98.0 bps');
  expect(html).toContain('0.98% better');
  expect(html).toContain('-196.1 bps');
  expect(html).toContain('This pool closed 1.961% lower than the peer pool');
  expect(html.match(/>QuoteMint per BaseMint</g)).toHaveLength(1);
  expect(html).not.toMatch(/USD|\$/);
  expect(html).toMatch(/role="status"[^>]*aria-live="polite"[^>]*>.*comparison (?:ready|available)/i);
});

it('keeps sign wording direction-aware and normalizes rounded negative zero', () => {
  const html = section(render({ status: 'success', data: { trade: detail.data.trade, comparison: {
    ...available, direction: 'sell_base', gapVsActualBps: '-0.049', gapVsPeerBps: '99.051', poolCloseDiffBps: '100',
  } } }));
  expect(html).toContain('0.0 bps');
  expect(html).not.toContain('-0.0 bps');
  expect(html).toContain('0.991% worse');
  expect(html).toContain('This pool closed 1.00% higher than the peer pool');
});

it('shows one UTC reference plus actual and peer evidence, DEX names, trade signature and attribution', () => {
  const html = section(render(comparisonSuccess));
  expect(html.toLowerCase()).toContain(`datetime="${referenceAt.toLowerCase()}"`);
  expect(html).toContain('2026-02-03 03:04:00 UTC');
  expect(html).toContain(`https://explorer.solana.com/address/${actualAddress}`);
  expect(html).toContain(`https://explorer.solana.com/address/${peerAddress}`);
  expect(html).toContain('aria-label="Copy actual pool address"');
  expect(html).toContain('aria-label="Copy peer pool address"');
  expect(html).toContain('Actual DEX');
  expect(html).toContain('Peer DEX');
  expect(html).toContain(`https://explorer.solana.com/tx/${signature}`);
  expect(html).toContain('Powered by CoinGecko API');
  expect(html).toContain('https://www.coingecko.com/en/api/');
});

it.each([
  ['PRIMARY_UNAVAILABLE', 'No usable prior close on the actual pool.'],
  ['NO_PEER_POOL', 'No other pool with this exact pair was found in the checked candidates.'],
  ['NO_ALIGNED_PEER_CANDLE', 'No peer candle at the same minute.'],
  ['PEER_DATA_UNAVAILABLE', 'Peer market data temporarily unavailable.'],
] as const)('shows only the mapped notice and permitted retry for %s', (reason, notice) => {
  const html = render({ status: 'success', data: { trade: detail.data.trade, comparison: { status: 'unavailable', reason } } });
  expect(html).toContain('Estimated vs prior pool close');
  expect(html).toContain('Approximate USD difference:');
  const comparison = section(html);
  expect(comparison).toContain(notice);
  expect(comparison.includes('>Try again</button>')).toBe(reason === 'PEER_DATA_UNAVAILABLE');
  expect(comparison).not.toContain('Your execution price');
});

it('scopes existing rate-limit messages to the comparison with an explicit retry', () => {
  const html = section(render({ status: 'error', error: new ApiError('RATE_LIMITED', 'wait', { retryAfterSeconds: 60 }) }));
  expect(html).toContain('Rate limit reached');
  expect(html).toContain('Wait 60 seconds before retrying.');
  expect(html).toContain('Retry</button>');
});

it('preserves the existing no-retry rule for offline service errors', () => {
  const html = section(render({ status: 'error', error: new ApiError('SERVICE_UNAVAILABLE', 'offline') }));
  expect(html).toContain('Live analysis is currently offline');
  expect(html).not.toContain('Retry</button>');
});

it('discloses reproducible buy and sell formulas in a native closed disclosure', () => {
  for (const direction of ['buy_base', 'sell_base'] as const) {
    const html = section(render({ status: 'success', data: { trade: detail.data.trade, comparison: { ...available, direction } } }));
    expect(html).toMatch(/<details\b(?![^>]*\bopen\b)[^>]*>\s*<summary\b[^>]*>.*How this comparison works/);
    expect(html).toContain(direction === 'buy_base' ? '(10.1 ÷ 10 − 1) × 10,000' : '(1 − 10.1 ÷ 10) × 10,000');
    expect(html).toContain(direction === 'buy_base' ? '(10.1 ÷ 10.2 − 1) × 10,000' : '(1 − 10.1 ÷ 10.2) × 10,000');
    expect(html).toContain('(10 ÷ 10.2 − 1) × 10,000');
  }
});

it('discloses candidate ordering and sample limits even without peer data or fabricated formula inputs', () => {
  const unavailable = { status: 'success', data: { trade: detail.data.trade, comparison: { status: 'unavailable', reason: 'NO_PEER_POOL' } } } as const;
  for (const state of [comparisonSuccess, unavailable]) {
    const html = section(render(state));
    expect(html).toContain('current pool list');
    expect(html).toContain('up to two eligible');
    expect(html).toContain('first qualifying');
    expect(html).toContain('same one-minute interval');
    expect(html).toContain('closed at or before the trade');
    expect(html).toContain('One peer pool is a historical sample.');
    expect(html).toContain('It does not show a price you could have received, a cause, a loss, or the best venue.');
    expect(html).toContain('Provider order reflects current listings, not historical liquidity.');
    expect(html.replace('could have received', '')).not.toMatch(/could have|saved|lost|best pool|recommend|slippage/i);
    if (state === unavailable) expect(html).not.toContain('× 10,000');
  }
});

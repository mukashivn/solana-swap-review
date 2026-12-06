import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TradeDetail } from '../src/features/wallet-review/components/TradeDetail';
import type { AnalysisResult, LoadState } from '../src/features/wallet-review/types';
import type { AvailablePoolComparisonV2 } from '../src/lib/api/client';
import { ApiError } from '../src/lib/api/errors';

const action = 'Compare with another pool of the same pair';
const signature = 'fixture-signature';
const actualAddress = 'ActualPool11111111111111111111111111111111';
const peerAddress = 'PeerPool2222222222222222222222222222222222';
const referenceAt = '2026-02-03T03:04:00Z';
const detail: LoadState<AnalysisResult> = {
  status: 'success',
  data: {
    trade: {
      id: 'fixture-trade',
      signature,
      occurredAt: '2026-02-03T03:04:55Z',
      poolAddress: actualAddress,
      dex: 'Actual DEX',
      tokenIn: { mint: 'QuoteMint', amount: '10.1' },
      tokenOut: { mint: 'BaseMint', amount: '1' },
      reportedVolumeUsd: '100',
    },
    analysis: {
      status: 'available',
      methodology: 'prior_pool_1m_close_v1',
      direction: 'buy_base',
      baseMint: 'BaseMint',
      quoteMint: 'QuoteMint',
      executedPrice: '10.1',
      referencePrice: '10',
      referenceAt,
      referenceAgeSec: 55,
      gapBps: '100',
    },
  },
};

const availableV2: AvailablePoolComparisonV2 = {
  status: 'available',
  methodology: 'same_pair_prior_close_v2',
  direction: 'buy_base',
  baseMint: 'BaseMint',
  quoteMint: 'QuoteMint',
  referenceAt,
  executedPrice: '10.1',
  actualPool: { poolAddress: actualAddress, dex: 'Actual DEX', close: '10' },
  peerPool: { poolAddress: peerAddress, dex: 'Peer DEX', close: '10.2' },
  gapVsActualBps: '100',
  gapVsPeerBps: '-98.0392156862745',
  poolCloseDiffBps: '-196.078431372549',
  candidatesConsidered: 3,
  candidatesQualified: 2,
  alternativesFailed: 0,
  alternativeOutcome: 'best',
  alternativesTiedAtBest: 1,
  actualVsAlternative: 'more_favorable',
};

const noop = () => {};
const props = { trade: detail.data.trade, detail, onBack: noop, onRetry: noop, onRefresh: noop };
const comparisonSuccess = { status: 'success', data: { trade: detail.data.trade, comparison: availableV2 } } as const;

type DetailProps = Parameters<typeof TradeDetail>[0];
function render(
  state: NonNullable<DetailProps['poolComparison']>['state'],
  detailOverride: LoadState<AnalysisResult> = detail,
  onCompareOverTime = noop,
) {
  return renderToStaticMarkup(
    <TradeDetail {...props} detail={detailOverride} poolComparison={{ state, onCompare: noop }} onCompareOverTime={onCompareOverTime} />,
  );
}
function section(html: string) {
  const match = html.match(/<section\b[^>]*class="[^"]*pool-comparison[^"]*"[^>]*>[\s\S]*?<\/section>/);
  expect(match, 'comparison section should be present').not.toBeNull();
  return match![0];
}

describe('PoolComparisonSection V2 & Trade Detail link (T030, T031, T032)', () => {
  it('gates the explicit action on the flag and an available detail benchmark, and exposes Compare this pair over time', () => {
    expect(renderToStaticMarkup(<TradeDetail {...props} />)).not.toContain(action);
    expect(render({ status: 'idle' }, { status: 'loading' })).not.toContain(action);
    expect(render({ status: 'idle' }, {
      status: 'success',
      data: { trade: detail.data.trade, analysis: { status: 'unavailable', reason: 'NO_POOL' } },
    })).not.toContain(action);

    const idle = render({ status: 'idle' }, detail, vi.fn());
    expect(idle).toMatch(new RegExp(`<button[^>]+type="button"[^>]*>${action}</button>`));
    expect(idle).toContain('Checks up to three other pools trading this exact pair at the same minute.');
    expect(idle).toContain('Compare this pair over time');
  });

  it.each(['queued', 'loading'] as const)('disables the submit action during %s and announces progress politely', (status) => {
    const html = section(render({ status }));
    expect(html).toMatch(new RegExp(`<button[^>]+disabled=""[^>]*>${action}</button>`));
    expect(html).toMatch(/role="status"[^>]*aria-live="polite"[^>]*>Comparing pools…/);
  });

  it('renders three prices, common unit, candidate count, disclaimer, evidence and CoinGecko attribution', () => {
    const html = section(render(comparisonSuccess));
    expect(html).toContain('3 candidates checked');
    expect(html).toMatch(/Your fill price<\/dt>.*?>10\.1<\/dd>/);
    expect(html).toMatch(/Executed pool prior close<\/dt>.*?>10<\/dd>/);
    expect(html).toMatch(/Best alternative prior close<\/dt>.*?>10\.2<\/dd>/);
    expect(html).toContain('Unknown token · QuoteMint per Unknown token · BaseMint');
    expect(html).toMatch(/The executed pool(?:&#x27;|')s prior close was more favorable than Peer DEX/);
    expect(html).toContain('Historical closing prices. Actual swap output depends on order size, fees and liquidity.');
    expect(html).toContain('Powered by CoinGecko API');
    expect(html).toContain(`https://explorer.solana.com/address/${actualAddress}`);
    expect(html).toContain(`https://explorer.solana.com/address/${peerAddress}`);
    expect(html).toContain(`https://explorer.solana.com/tx/${signature}`);
  });

  it('renders only-alternative + partial missing-data warning when 1 qualified and 1 failed', () => {
    const html = section(render({
      status: 'success',
      data: {
        trade: detail.data.trade,
        comparison: {
          ...availableV2,
          candidatesConsidered: 2,
          candidatesQualified: 1,
          alternativesFailed: 1,
          alternativeOutcome: 'only',
          alternativesTiedAtBest: 1,
          actualVsAlternative: 'less_favorable',
        },
      },
    }));
    expect(html).toContain('Only comparable alternative');
    expect(html).toContain('Some alternative pool data could not be loaded');
    expect(html).toMatch(/Peer DEX(?:&#x27;|')s prior close was more favorable than the executed pool/);
  });

  it('renders alternatives tie count from alternativesTiedAtBest (never candidatesQualified) and equal copy', () => {
    // 3 qualified, 2 tied -> MUST render "2 alternatives shared the best close"
    const html = section(render({
      status: 'success',
      data: {
        trade: detail.data.trade,
        comparison: {
          ...availableV2,
          candidatesConsidered: 3,
          candidatesQualified: 3,
          alternativesFailed: 0,
          alternativeOutcome: 'tie',
          alternativesTiedAtBest: 2,
          actualVsAlternative: 'equal',
        },
      },
    }));
    expect(html).toContain('2 alternatives shared the best close');
    expect(html).not.toContain('3 alternatives shared the best close');
    expect(html).toMatch(/The executed pool(?:&#x27;|')s prior close matched Peer DEX/);
  });

  it.each([
    ['PRIMARY_UNAVAILABLE', 'No usable prior close on the actual pool.'],
    ['NO_PEER_POOL', 'No other pool with this exact pair was found in the checked candidates.'],
    ['NO_ALIGNED_PEER_CANDLE', 'No comparable pool had data for this minute'],
    ['PEER_DATA_UNAVAILABLE', 'Some alternative pool data could not be loaded'],
  ] as const)('shows distinct unavailable notice and retry rules for %s while keeping executed-pool benchmark', (reason, notice) => {
    const html = render({ status: 'success', data: { trade: detail.data.trade, comparison: { status: 'unavailable', reason } } });
    expect(html).toContain('10.1');
    const comp = section(html);
    expect(comp).toContain(notice);
    expect(comp.includes('>Try again</button>')).toBe(reason === 'PEER_DATA_UNAVAILABLE');
  });

  it('scopes rate-limit and offline errors cleanly', () => {
    const rateHtml = section(render({ status: 'error', error: new ApiError('RATE_LIMITED', 'wait', { retryAfterSeconds: 60 }) }));
    expect(rateHtml).toContain('Rate limit reached');
    expect(rateHtml).toContain('Retry</button>');

    const offHtml = section(render({ status: 'error', error: new ApiError('SERVICE_UNAVAILABLE', 'offline') }));
    expect(offHtml).toContain('Live analysis is currently offline');
    expect(offHtml).not.toContain('Retry</button>');
  });
});

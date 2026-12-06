import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PriceComparisonCard } from '../src/features/wallet-review/components/PriceComparisonCard';
import { TradeDetail } from '../src/features/wallet-review/components/TradeDetail';
import type { AvailableAnalysis, PoolTrade } from '../src/features/wallet-review/types';
import { isReusableAnalysis } from '../src/features/wallet-review/hooks/useWalletReview';
import { ApiError } from '../src/lib/api/errors';

const trade: PoolTrade = {
  id: 'trade', signature: 'signature', occurredAt: '2026-01-02T03:04:56Z', poolAddress: null, dex: null,
  tokenIn: { mint: 'input', amount: '125' }, tokenOut: { mint: 'output', amount: '5' }, reportedVolumeUsd: null,
};
const available: AvailableAnalysis = {
  status: 'available', methodology: 'prior_pool_1m_close_v1', direction: 'buy_base', baseMint: 'output', quoteMint: 'input',
  executedPrice: '25', referencePrice: '24.91', referenceAt: '2026-01-02T03:04:00Z', referenceAgeSec: 56, gapBps: '36.13',
};
const noop = () => {};
const props = { trade, onBack: noop, onRetry: noop, onRefresh: noop };

describe('trade-detail evidence and freshness', () => {
  it('reuses resolved results but not a temporary market-data outage', () => {
    expect(isReusableAnalysis({ trade, analysis: available })).toBe(true);
    expect(isReusableAnalysis({ trade, analysis: { status: 'unavailable', reason: 'NO_POOL' } })).toBe(true);
    expect(isReusableAnalysis({ trade, analysis: { status: 'unavailable', reason: 'MARKET_DATA_UNAVAILABLE' } })).toBe(false);
  });
  it('preserves native amounts and Unknown token labels with no price claim for an unverified pool', () => {
    const html = renderToStaticMarkup(<TradeDetail {...props} detail={{ status: 'success', data: { trade, analysis: { status: 'unavailable', reason: 'NO_POOL' } } }} />);
    expect(html).toContain('125 Unknown token · input');
    expect(html).toContain('5 Unknown token · output');
    expect(html).toContain('Prior pool close');
    expect(html).toContain('—');
    expect(html).not.toContain('Executed price');
  });
  it('preserves UTC fill time during a detail-level request error', () => {
    const html = renderToStaticMarkup(<TradeDetail {...props} detail={{ status: 'error', error: new ApiError('NETWORK_ERROR', 'failed') }} />);
    expect(html).toContain('2026-01-02 03:04:56 UTC');
  });
  it('explains latest eligible same-pool candle selection', () => {
    const html = renderToStaticMarkup(<PriceComparisonCard trade={trade} analysis={available} />);
    expect(html).toContain('latest eligible one-minute candle from the same pool');
  });
});


it('leads with direction-aware relative conclusion and keeps bps secondary with reported volume', () => {
  function render(gapBps: string, reportedVolumeUsd: string | null) {
    return renderToStaticMarkup(<TradeDetail {...props} detail={{ status: 'success', data: {
      trade: { ...trade, dex: 'Byreal', reportedVolumeUsd }, analysis: { ...available, gapBps },
    } }} />);
  }
  const worseHtml = render('24.19', '1000');
  expect(worseHtml).toMatch(/Your fill price was 0\.36% above Byreal(?:&#x27;|')s prior close/);
  expect(worseHtml).toContain('+24.2 bps');
  expect(worseHtml).toContain('Worse than prior close');
  expect(worseHtml).toContain('$2.42');
  expect(render('-24.19', '1000')).toContain('Better than prior close');
  expect(render('0.049', '1000')).toContain('Near prior close');
  expect(render('0.049', '1000')).not.toContain('$');
  expect(render('24.19', null)).toContain('USD estimate unavailable');
});

it('offers retry for a recorded service outage without changing ordinary detail errors', () => {
  const error = new ApiError('SERVICE_UNAVAILABLE', 'offline');
  const detail = { status: 'error', error } as const;
  const snapshot = renderToStaticMarkup(<TradeDetail {...props} detail={detail} reviewIssue={{ type: 'error', error }} />);
  const ordinary = renderToStaticMarkup(<TradeDetail {...props} detail={detail} />);
  expect(snapshot).toContain('Live analysis is currently offline');
  expect(ordinary).toContain('Live analysis is currently offline');
  expect(ordinary).not.toContain('Retry');
  expect(snapshot).toContain('Retry');
});

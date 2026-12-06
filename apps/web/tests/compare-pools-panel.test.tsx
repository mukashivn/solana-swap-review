import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ComparePoolsForm } from '../src/features/compare-pools/components/ComparePoolsForm';
import { CompareResults } from '../src/features/compare-pools/components/CompareResults';
import { CompareStates } from '../src/features/compare-pools/components/CompareStates';
import { toTokenOption, PRESET_TOKENS } from '../src/features/compare-pools/tokens';
import { StatusBanner } from '../src/features/wallet-review/components/StatusBanner';
import type { PairComparisonResult } from '../src/lib/api/client';
import { ApiError } from '../src/lib/api/errors';

const SOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const UNKNOWN = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const POOL_1 = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
const POOL_2 = '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2';
const POOL_3 = '7qbRF6YsyGuLUVs6Y1q64bdVrfe4ZcUUz1JRdoVNUJnm';

const noop = () => {};

function baseResult(overrides: Partial<PairComparisonResult> = {}): PairComparisonResult {
  return {
    status: 'available',
    methodology: 'pair_minute_lead_v1',
    sellMint: SOL,
    buyMint: USDC,
    priceUnit: 'buy_per_sell',
    windowStart: '2026-01-01T10:00:00.000Z',
    windowEnd: '2026-01-01T10:15:00.000Z',
    requestedMinutes: 15,
    commonMinutes: 12,
    tieMinutes: 2,
    minimumCommonMinutes: 8,
    poolsChecked: 2,
    poolsCompared: 2,
    poolsFailed: 0,
    ranked: true,
    insufficientReason: null,
    notCompared: [],
    discovery: { sides: [{ side: 'sell', status: 'success', rowsSearched: 3 }], uniqueMatches: 2 },
    latestSharedMinute: null,
    singlePoolClose: null,
    pools: [
      { poolAddress: POOL_1, dex: 'Orca', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 15, minutesLed: 7, rank: 1 },
      { poolAddress: POOL_2, dex: 'Raydium', selectionOrder: 2, status: 'compared', failureReason: null, minutesWithData: 12, minutesLed: 3, rank: 2 },
    ],
    ...overrides,
  };
}

describe('Compare Pools UI states and form validation (T015, T019, T020, T021)', () => {
  it('resolves preset tokens and unknown symbol-less tokens accurately', () => {
    expect(PRESET_TOKENS.map((t) => t.label)).toEqual(['SOL', 'USDC', 'USDT', 'JUP', 'BONK', 'RAY']);
    expect(toTokenOption(SOL)).toMatchObject({ label: 'SOL', source: 'preset' });
    expect(toTokenOption(UNKNOWN)).toEqual({ mint: UNKNOWN, label: null, source: 'pasted' });
  });

  it('blocks incomplete pair and identical mints inline on ComparePoolsForm', () => {
    const incomplete = renderToStaticMarkup(
      <ComparePoolsForm
        sell={null}
        buy={null}
        windowMinutes={15}
        loading={false}
        onSellChange={noop}
        onBuyChange={noop}
        onSwapDirection={noop}
        onWindowChange={noop}
        onSubmit={noop}
      />,
    );
    expect(incomplete).toMatch(/<button[^>]+disabled=""[^>]*>Compare pools<\/button>/);

    const identical = renderToStaticMarkup(
      <ComparePoolsForm
        sell={toTokenOption(SOL)}
        buy={toTokenOption(SOL)}
        windowMinutes={15}
        loading={false}
        onSellChange={noop}
        onBuyChange={noop}
        onSwapDirection={noop}
        onWindowChange={noop}
        onSubmit={noop}
      />,
    );
    expect(identical).toMatch(/<button[^>]+disabled=""[^>]*>Compare pools<\/button>/);
    expect(identical).toContain('Sell and buy tokens must be different.');
  });

  it('renders all non-ranked and error states plus disclaimer without stale rankings', () => {
    const idleHtml = renderToStaticMarkup(<CompareStates state={{ status: 'idle' }} promptResubmit={false} hasPair={false} onRetry={noop} />);
    expect(idleHtml).toContain('Incomplete pair — select distinct Sell and Buy tokens, then press Compare pools.');

    const promptHtml = renderToStaticMarkup(<CompareStates state={{ status: 'idle' }} promptResubmit hasPair onRetry={noop} />);
    expect(promptHtml).toContain('Compare pools');

    const loadingHtml = renderToStaticMarkup(
      <CompareStates state={{ status: 'loading', submissionId: 1, input: { sellMint: SOL, buyMint: USDC, windowMinutes: 15 } }} promptResubmit={false} hasPair onRetry={noop} />,
    );
    expect(loadingHtml).toContain('Comparing');

    const errorHtml = renderToStaticMarkup(
      <CompareStates
        state={{
          status: 'error',
          submissionId: 1,
          input: { sellMint: SOL, buyMint: USDC, windowMinutes: 15 },
          error: new ApiError('UPSTREAM_UNAVAILABLE', 'Down'),
        }}
        promptResubmit={false}
        hasPair
        onRetry={noop}
      />,
    );
    expect(errorHtml).toContain('Retry</button>');
    expect(errorHtml).not.toMatch(/disabled=""[^>]*>.*Retry<\/button>/);

    for (const code of ['RATE_LIMITED', 'UPSTREAM_THROTTLED'] as const) {
      const throttledHtml = renderToStaticMarkup(
        <CompareStates
          state={{
            status: 'error',
            submissionId: 1,
            input: { sellMint: SOL, buyMint: USDC, windowMinutes: 15 },
            error: new ApiError(code, 'Busy', { retryAfterSeconds: 12 }),
            retryAfterUntil: Date.now() + 12_000,
          }}
          promptResubmit={false}
          hasPair
          onRetry={noop}
        />,
      );
      expect(throttledHtml).toContain('Wait 12 seconds before retrying.');
      expect(throttledHtml).toMatch(/disabled=""[^>]*>.*Retry<\/button>/);
    }

    for (const [reason, expectedText] of [
      ['NO_POOLS', 'No matching pool in the 3 pool results searched'],
      ['NO_USABLE_POOLS', 'Pools were found but none had usable price data in this window'],
      ['SINGLE_POOL', 'One usable pool'],
      ['LOW_COMMON_MINUTES', 'Not enough data to rank pools'],
    ] as const) {
      const result = baseResult({
        status: 'insufficient_data',
        ranked: false,
        insufficientReason: reason,
        notCompared: [],
        discovery: { sides: [{ side: 'sell', status: 'success', rowsSearched: 3 }], uniqueMatches: 2 },
        latestSharedMinute: null,
        singlePoolClose: null,
        pools: reason === 'NO_POOLS' ? [] : [
          { poolAddress: POOL_1, dex: 'Orca', selectionOrder: 1, status: reason === 'NO_USABLE_POOLS' ? 'failed' : 'compared', failureReason: reason === 'NO_USABLE_POOLS' ? 'ORIENTATION_UNVERIFIED' : null, minutesWithData: reason === 'NO_USABLE_POOLS' ? 0 : 10, minutesLed: 0, rank: null },
        ],
      });
      const html = renderToStaticMarkup(<CompareResults result={result} />);
      expect(html).toContain(expectedText);
      expect(html).toContain('Historical closing prices. Actual swap output depends on order size, fees and liquidity.');
      expect(html).toContain('Powered by CoinGecko API');
    }
  });

  it('renders partial comparison, tie minutes, full ranked cards and disclaimer', () => {
    const partial = baseResult({
      status: 'partial',
      poolsChecked: 3,
      poolsCompared: 2,
      poolsFailed: 1,
      pools: [
        { poolAddress: POOL_1, dex: 'Orca', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 15, minutesLed: 7, rank: 1 },
        { poolAddress: POOL_2, dex: 'Raydium', selectionOrder: 2, status: 'compared', failureReason: null, minutesWithData: 12, minutesLed: 3, rank: 2 },
        { poolAddress: POOL_3, dex: 'Meteora', selectionOrder: 3, status: 'failed', failureReason: 'UPSTREAM_ERROR', minutesWithData: 0, minutesLed: 0, rank: null },
      ],
    });
    const html = renderToStaticMarkup(<CompareResults result={partial} />);
    expect(html).toContain('Orca led in 7 of 12 comparable minutes');
    expect(html).toContain('12 of 15 minutes had data across all 2 pools');
    expect(html).toContain('Partial comparison · 1 pool(s) could not be loaded');
    expect(html).toContain('2 minutes were tied');
    expect(html).toContain('Meteora');
    expect(html).toContain('Historical closing prices. Actual swap output depends on order size, fees and liquidity.');
  });

  it('discloses found-but-not-compared pools separately from technical failures (T010)', () => {
    const result = baseResult({
      status: 'available',
      poolsChecked: 2,
      poolsCompared: 2,
      poolsFailed: 0,
      notCompared: [
        { poolAddress: POOL_3, dex: 'Meteora', reason: 'ORIENTATION_UNVERIFIED' },
        { poolAddress: '5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6', dex: null, reason: 'SELECTION_CAP' },
      ],
    });
    const html = renderToStaticMarkup(<CompareResults result={result} />);
    expect(html).toContain('Found, not compared');
    expect(html).toContain('Meteora');
    expect(html).toContain('Price direction not verified for this pair');
    expect(html).toContain('Only 3 pools are compared per request');
    // Not a failure: no partial banner and no "Missing" counter for disclosed-only pools.
    expect(html).not.toContain('Partial comparison');
    expect(html).not.toContain('Missing');
    expect(html).toContain(POOL_3.slice(0, 4));

    const none = renderToStaticMarkup(<CompareResults result={baseResult({ notCompared: [] })} />);
    expect(none).not.toContain('Found, not compared');
  });

  it('explains partial results caused by selected pools without comparable data, not a load failure (T010)', () => {
    const result = baseResult({
      status: 'partial',
      poolsChecked: 3,
      poolsCompared: 2,
      poolsFailed: 0,
      pools: [
        { poolAddress: POOL_1, dex: 'Orca', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 15, minutesLed: 7, rank: 1 },
        { poolAddress: POOL_2, dex: 'Raydium', selectionOrder: 2, status: 'compared', failureReason: null, minutesWithData: 12, minutesLed: 3, rank: 2 },
        { poolAddress: POOL_3, dex: 'Meteora', selectionOrder: 3, status: 'no_data', failureReason: null, minutesWithData: 0, minutesLed: 0, rank: null },
      ],
    });
    const html = renderToStaticMarkup(<CompareResults result={result} />);
    expect(html).toContain('1 selected pool(s) had no comparable data');
    expect(html).not.toContain('could not be loaded');
    expect(html).not.toContain('Missing');
  });

  it('drops stale wait copy once CompareStates / StatusBanner cooldown ends, while preserving unmanaged fallback', () => {
    const expiredHtml = renderToStaticMarkup(
      <CompareStates
        state={{
          status: 'error',
          submissionId: 1,
          input: { sellMint: SOL, buyMint: USDC, windowMinutes: 15 },
          error: new ApiError('RATE_LIMITED', 'Busy', { retryAfterSeconds: 12 }),
          retryAfterUntil: Date.now() - 1000,
        }}
        promptResubmit={false}
        hasPair
        onRetry={noop}
      />,
    );
    expect(expiredHtml).not.toContain('Wait 12 seconds before retrying.');
    expect(expiredHtml).toContain('You can retry now.');
    expect(expiredHtml).not.toMatch(/disabled=""[^>]*>.*Retry<\/button>/);

    const unmanagedHtml = renderToStaticMarkup(
      <StatusBanner
        state="error"
        error={new ApiError('RATE_LIMITED', 'Busy', { retryAfterSeconds: 60 })}
        onRetry={noop}
      />,
    );
    expect(unmanagedHtml).toContain('Wait 60 seconds before retrying.');
  });
});

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ComparePoolsForm } from '../src/features/compare-pools/components/ComparePoolsForm';
import { CompareResults } from '../src/features/compare-pools/components/CompareResults';
import { CompareStates } from '../src/features/compare-pools/components/CompareStates';
import { toTokenOption } from '../src/features/compare-pools/tokens';
import { TokenLabelsProvider } from '../src/features/wallet-review/components/TokenName';
import { ApiError } from '../src/lib/api/errors';
import { pairResult, POOL_A, POOL_B, POOL_UNVERIFIED, SOL, USDC } from './feature005-fixtures';

const noop = () => {};
const emptyResult = (overrides: Parameters<typeof pairResult>[0] = {}) =>
  pairResult({
    status: 'insufficient_data',
    ranked: false,
    commonMinutes: 0,
    tieMinutes: 0,
    poolsChecked: 0,
    poolsCompared: 0,
    poolsFailed: 0,
    pools: [],
    notCompared: [],
    ...overrides,
  });

describe('US2 honest empty and low-coverage states (T012)', () => {
  it('NO_POOLS states the searched scope and a next action, never a network-wide claim', () => {
    const html = renderToStaticMarkup(
      <CompareResults
        result={emptyResult({
          insufficientReason: 'NO_POOLS',
          discovery: { sides: [{ side: 'sell', status: 'success', rowsSearched: 20 }], uniqueMatches: 0 },
        })}
      />,
    );
    expect(html).toContain('No matching pool in the 20 pool results searched');
    expect(html).toContain('opposite direction');
    expect(html).not.toContain('No pools found for this pair');
  });

  it('NO_VERIFIED_POOLS says matches were found but none are verified, and lists them as not compared', () => {
    const html = renderToStaticMarkup(
      <CompareResults
        result={emptyResult({
          insufficientReason: 'NO_VERIFIED_POOLS',
          discovery: { sides: [{ side: 'sell', status: 'success', rowsSearched: 12 }], uniqueMatches: 1 },
          notCompared: [{ poolAddress: POOL_UNVERIFIED, dex: 'Meteora', reason: 'ORIENTATION_UNVERIFIED' }],
        })}
      />,
    );
    expect(html).toContain('Found 1 matching pool, none with a verified price direction yet');
    expect(html).toContain('Found, not compared');
    expect(html).not.toContain('Missing');
  });

  it('reports an unavailable search side separately from an empty one', () => {
    const html = renderToStaticMarkup(
      <CompareResults
        result={emptyResult({
          insufficientReason: 'NO_POOLS',
          discovery: {
            sides: [
              { side: 'sell', status: 'success', rowsSearched: 20 },
              { side: 'buy', status: 'unavailable', rowsSearched: 0 },
            ],
            uniqueMatches: 0,
          },
        })}
      />,
    );
    expect(html).toContain('Buy-side search was unavailable');
  });

  it('shows compared pool count and comparable minutes in the summary', () => {
    const html = renderToStaticMarkup(
      <CompareResults
        result={pairResult({
          commonMinutes: 11,
          discovery: { sides: [{ side: 'sell', status: 'success', rowsSearched: 14 }], uniqueMatches: 2 },
        })}
      />,
    );
    expect(html).toContain('Searched 14 pool results');
    expect(html).toContain('11 of 15 minutes had data across all 2 pools');
  });

  it('keeps a provider failure an error, not a "no pools" suggestion', () => {
    const html = renderToStaticMarkup(
      <CompareStates
        state={{ status: 'error', submissionId: 1, input: { sellMint: SOL, buyMint: USDC, windowMinutes: 15 }, error: new ApiError('UPSTREAM_TIMEOUT', 'The data provider took too long to respond.') }}
        promptResubmit={false}
        hasPair
        onRetry={noop}
      />,
    );
    expect(html).toContain('Request timed out');
    expect(html).not.toContain('pool results searched');
    expect(html).not.toContain('No matching pool');
  });

  it.each(['UPSTREAM_UNAVAILABLE', 'UPSTREAM_SCHEMA'] as const)(
    '%s names the pool search, is not a no-pools result and suggests retrying (T045)',
    (code) => {
      const html = renderToStaticMarkup(
        <CompareStates
          state={{ status: 'error', submissionId: 1, input: { sellMint: SOL, buyMint: USDC, windowMinutes: 15 }, error: new ApiError(code, 'Down') }}
          promptResubmit={false}
          hasPair
          onRetry={noop}
        />,
      );
      expect(html).toContain('Pool search unavailable');
      expect(html).toContain('not a sign that no pools exist');
      expect(html).toContain('Try again');
      expect(html).not.toContain('Trade data could not be loaded');
      expect(html).not.toContain('No matching pool');
    },
  );
});

describe('US2 verified pair indicator (T012, T017)', () => {
  const form = (sellMint: string, buyMint: string) =>
    renderToStaticMarkup(
      <ComparePoolsForm
        sell={toTokenOption(sellMint)}
        buy={toTokenOption(buyMint)}
        windowMinutes={15}
        loading={false}
        onSellChange={noop}
        onBuyChange={noop}
        onSwapDirection={noop}
        onWindowChange={noop}
        onSubmit={noop}
      />,
    );

  it('labels a pair with checked-in verified pools without calling it live data', () => {
    const html = form(SOL, USDC);
    expect(html).toContain('Verified pools on file for this pair');
    expect(html).toContain('not a live availability check');
  });

  it('labels the reverse direction as verified too', () => {
    expect(form(USDC, SOL)).toContain('Verified pools on file for this pair');
  });

  it('says other pairs may find pools but cannot be ranked yet', () => {
    const jup = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
    const html = form(jup, SOL);
    expect(html).toContain('No verified pools on file for this pair');
    expect(html).not.toContain('Verified pools on file for this pair');
  });
});

describe('US5 frequency and same-minute magnitude (T031)', () => {
  const snapshot = {
    closedAt: '2026-12-05T09:28:00.000Z',
    pools: [
      { poolAddress: POOL_A, close: '57.1234', gapFromHighest: '0', isHighest: true },
      { poolAddress: POOL_B, close: '57.1233', gapFromHighest: '0.0001', isHighest: false },
    ],
  };

  it('shows frequency and magnitude as separate labelled sections with unit and UTC time', () => {
    const html = renderToStaticMarkup(<CompareResults result={pairResult({ latestSharedMinute: snapshot })} />);
    expect(html).toContain('How often each pool led');
    expect(html).toContain('Price gap at the latest shared minute');
    expect(html).toContain('2026-12-05 09:28 UTC');
    expect(html).toContain('USDC per 1 SOL');
    expect(html).toContain('Historical close, not a live quote');
    expect(html.indexOf('How often each pool led')).toBeLessThan(html.indexOf('Price gap at the latest shared minute'));
  });

  it('marks the highest close with text, not color alone, and shows each gap', () => {
    const html = renderToStaticMarkup(<CompareResults result={pairResult({ latestSharedMinute: snapshot })} />);
    expect(html).toContain('Highest');
    expect(html).toContain('57.1234');
    expect(html).toContain('0.0001 below highest');
  });

  it('labels every exact tie as highest', () => {
    const tied = {
      closedAt: snapshot.closedAt,
      pools: [
        { poolAddress: POOL_A, close: '10', gapFromHighest: '0', isHighest: true },
        { poolAddress: POOL_B, close: '10', gapFromHighest: '0', isHighest: true },
      ],
    };
    const html = renderToStaticMarkup(<CompareResults result={pairResult({ latestSharedMinute: tied })} />);
    expect(html.match(/Highest/g)?.length).toBe(2);
    expect(html).toContain('Tied at the highest close');
  });

  it('never rounds a nonzero gap to zero', () => {
    const tiny = {
      closedAt: snapshot.closedAt,
      pools: [
        { poolAddress: POOL_A, close: '1.00000000000000000002', gapFromHighest: '0', isHighest: true },
        { poolAddress: POOL_B, close: '1.00000000000000000001', gapFromHighest: '0.00000000000000000001', isHighest: false },
      ],
    };
    const html = renderToStaticMarkup(<CompareResults result={pairResult({ latestSharedMinute: tiny })} />);
    expect(html).toContain('0.00000000000000000001 below highest');
    expect(html.match(/Highest/g)?.length).toBe(1);
  });

  it('keeps ranking text without a snapshot and makes no live-quote or savings claim', () => {
    const html = renderToStaticMarkup(<CompareResults result={pairResult()} />);
    expect(html).not.toContain('Price gap at the latest shared minute');
    expect(html).not.toMatch(/save|savings|best price|live quote(?!\b.*not)/i);
  });

  it('shows no leader below the floor but still a factual snapshot when pools share a minute', () => {
    const html = renderToStaticMarkup(
      <CompareResults
        result={pairResult({
          status: 'insufficient_data',
          ranked: false,
          insufficientReason: 'LOW_COMMON_MINUTES',
          commonMinutes: 5,
          latestSharedMinute: snapshot,
          pools: pairResult().pools.map((p) => ({ ...p, rank: null, minutesLed: 0 })),
        })}
      />,
    );
    expect(html).toContain('Not enough data to rank pools');
    expect(html).toContain('Price gap at the latest shared minute');
    expect(html).not.toContain('led in');
  });

  it('shows a single usable pool close without gap or rank', () => {
    const html = renderToStaticMarkup(
      <CompareResults
        result={pairResult({
          status: 'insufficient_data',
          ranked: false,
          insufficientReason: 'SINGLE_POOL',
          poolsCompared: 1,
          commonMinutes: 0,
          latestSharedMinute: null,
          singlePoolClose: { poolAddress: POOL_A, closedAt: '2026-12-05T09:27:00.000Z', close: '57.12' },
          pools: [pairResult().pools[0]!].map((p) => ({ ...p, rank: null, minutesLed: 0 })),
        })}
      />,
    );
    expect(html).toContain('Latest close of the only usable pool');
    expect(html).toContain('57.12');
    expect(html).not.toContain('below highest');
    expect(html).not.toContain('Price gap at the latest shared minute');
  });
});

describe('provider labels reach Compare Pools (Review Wallet -> Compare this pair)', () => {
  const FOREIGN = 'Xsue1111111111111111111111111111111111113bd1';
  const labels = new Map([[FOREIGN, { symbol: 'XSUE', name: 'Xsue Token' }]]);
  const form = () =>
    renderToStaticMarkup(
      <TokenLabelsProvider value={labels}>
        <ComparePoolsForm
          sell={toTokenOption(FOREIGN)}
          buy={toTokenOption(USDC)}
          windowMinutes={15}
          loading={false}
          onSellChange={noop}
          onBuyChange={noop}
          onSwapDirection={noop}
          onWindowChange={noop}
          onSubmit={noop}
        />
      </TokenLabelsProvider>,
    );

  it('shows a provider label next to the shortened mint in the picker chip', () => {
    const html = form();
    expect(html).toContain('XSUE · Xsue...3bd1');
    expect(html).not.toContain('Unknown token · Xsue');
  });

  it('keeps Unknown token for a mint without a label and curated tokens unchanged', () => {
    const html = renderToStaticMarkup(
      <ComparePoolsForm
        sell={toTokenOption(FOREIGN)}
        buy={toTokenOption(USDC)}
        windowMinutes={15}
        loading={false}
        onSellChange={noop}
        onBuyChange={noop}
        onSwapDirection={noop}
        onWindowChange={noop}
        onSubmit={noop}
      />,
    );
    expect(html).toContain('Unknown token · Xsue...3bd1');
    expect(html).toContain('USDC · EPjF...Dt1v');
  });

  it('uses the provider label in the result headline unit without hiding the mint', () => {
    const html = renderToStaticMarkup(
      <TokenLabelsProvider value={labels}>
        <CompareResults result={pairResult({ sellMint: FOREIGN, buyMint: USDC })} />
      </TokenLabelsProvider>,
    );
    expect(html).toContain('XSUE');
    expect(html).not.toContain('Unknown token · Xsue');
  });
});

describe('Feature 006 runtime pool direction (T011, T019)', () => {
  function form(runtimePoolDirection?: boolean) {
    return renderToStaticMarkup(
      <ComparePoolsForm
        sell={toTokenOption(SOL)}
        buy={toTokenOption(USDC)}
        windowMinutes={15}
        loading={false}
        runtimePoolDirection={runtimePoolDirection}
        onSellChange={noop}
        onBuyChange={noop}
        onSwapDirection={noop}
        onWindowChange={noop}
        onSubmit={noop}
      />,
    );
  }

  it('preserves the registry hint when runtime mode is absent or off', () => {
    for (const enabled of [undefined, false]) {
      const html = form(enabled);
      expect(html).toContain('Verified pools on file for this pair');
      expect(html).not.toContain('Pools may be checked against recent swaps.');
    }
  });

  it('replaces the registry hint without promising a rank when enabled', () => {
    const html = form(true);
    expect(html).toContain('Pools may be checked against recent swaps.');
    expect(html).not.toMatch(/pools on file|cannot be ranked/i);
  });

  it('separates recent-swap and recorded direction evidence without promising freshness or executable rates', () => {
    const pools = pairResult().pools;
    const html = renderToStaticMarkup(
      <CompareResults result={pairResult({ pools: [
        { ...pools[0]!, directionSource: 'recorded' },
        { ...pools[1]!, directionSource: 'recent_swaps' },
        { ...pools[0]!, poolAddress: POOL_UNVERIFIED, status: 'no_data', rank: null },
      ] })} />,
    );
    expect(html).toContain('Direction from recorded evidence');
    expect(html).toContain('Direction checked from recent swaps');
    expect(html.match(/Direction (from recorded evidence|checked from recent swaps)/g)).toHaveLength(2);
    expect(html).toContain('Historical closing prices. Actual swap output depends on order size, fees and liquidity.');
    expect(html).not.toMatch(/fresh|checked just now|live rate|executable rate|savings/i);
  });

  const reasons = [
    ['NO_RECENT_SWAPS', 'No recent swaps to check'],
    ['NEAR_PARITY', 'Price too close to 1:1'],
    ['SWAPS_DISAGREE', 'Swaps disagree with price history'],
    ['SWAP_PAIR_MISMATCH', 'Swaps do not match this pair'],
    ['RUNTIME_SELECTION_CAP', 'Not checked: up to 3 pools compared'],
    ['CHECK_SKIPPED', 'Check skipped, try again shortly'],
    ['CHECK_UNAVAILABLE', 'Check unavailable'],
    ['SELECTION_CAP', 'Only 3 pools are compared per request'],
    ['ORIENTATION_UNVERIFIED', 'Price direction not verified for this pair'],
  ] as const;

  function unranked(reason: (typeof reasons)[number][0], requestedMinutes: 15 | 60 = 15) {
    return renderToStaticMarkup(
      <CompareResults result={emptyResult({
        insufficientReason: 'NO_VERIFIED_POOLS',
        requestedMinutes,
        discovery: { sides: [{ side: 'sell', status: 'success', rowsSearched: 1 }], uniqueMatches: 1 },
        notCompared: [{ poolAddress: POOL_UNVERIFIED, dex: 'Meteora', reason }],
      })} />,
    );
  }

  it.each(reasons)('shows reason %s and only suggests a longer window for no recent swaps', (reason, copy) => {
    const html = unranked(reason);
    expect(html).toContain(copy);
    if (reason === 'CHECK_UNAVAILABLE') {
      expect(html).not.toContain('not failed requests');
      expect(html).not.toContain('Their price direction cannot be checked yet');
    }
    if (reason === 'NO_RECENT_SWAPS') {
      expect(html).toContain('Try a 60-minute window.');
    } else {
      expect(html).not.toContain('Try a 60-minute window.');
    }
  });

  it('announces available exclusion reasons to assistive technology after comparison', () => {
    const html = renderToStaticMarkup(
      <CompareStates
        state={{ status: 'success', submissionId: 1, input: { sellMint: SOL, buyMint: USDC, windowMinutes: 15 }, result: pairResult({
          notCompared: [{ poolAddress: POOL_UNVERIFIED, dex: 'Meteora', reason: 'CHECK_UNAVAILABLE' }],
        }) }}
        promptResubmit={false}
        hasPair
        onRetry={noop}
      />,
    );
    expect(html).toMatch(/role="status">[^<]*Some matching pools were not compared\. See results for reasons\./);
  });

  it('does not suggest a longer window at 60 minutes', () => {
    const html = unranked('NO_RECENT_SWAPS', 60);
    expect(html).toContain('No recent swaps to check');
    expect(html).not.toContain('Try a 60-minute window.');
  });
});

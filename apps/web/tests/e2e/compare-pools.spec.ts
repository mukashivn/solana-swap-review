import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const P1 = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
const P2 = '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2';
const P3 = '7qbRF6YsyGuLUVs6Y1q64bdVrfe4ZcUUz1JRdoVNUJnm';

function pairDto(sellMint: string, buyMint: string, windowMinutes: 15 | 60, overrides: Record<string, unknown> = {}) {
  return {
    status: 'available',
    methodology: 'pair_minute_lead_v1',
    sellMint,
    buyMint,
    priceUnit: 'buy_per_sell',
    windowStart: '2026-01-01T10:00:00.000Z',
    windowEnd: windowMinutes === 15 ? '2026-01-01T10:15:00.000Z' : '2026-01-01T11:00:00.000Z',
    requestedMinutes: windowMinutes,
    commonMinutes: 12,
    tieMinutes: 0,
    minimumCommonMinutes: windowMinutes === 15 ? 8 : 30,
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
      { poolAddress: P1, dex: 'Orca', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 15, minutesLed: 9, rank: 1 },
      { poolAddress: P2, dex: 'Raydium', selectionOrder: 2, status: 'compared', failureReason: null, minutesWithData: 12, minutesLed: 3, rank: 2 },
    ],
    ...overrides,
  };
}

test('covers all Compare Pools states, stale-response guarding, Retry and Edit comparison', async ({ page }) => {
  await page.goto('/?tab=compare');
  // 1. incomplete pair
  await expect(page.getByText(/incomplete pair/i).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Compare pools' })).toBeDisabled();

  // Identical mints blocked inline
  await page.getByRole('group', { name: 'Sell' }).getByRole('option', { name: 'SOL', exact: true }).click();
  await page.getByRole('group', { name: 'Buy' }).getByRole('option', { name: 'SOL', exact: true }).click();
  await expect(page.getByText('Sell and buy tokens must be different.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Compare pools' })).toBeDisabled();

  // Pick SOL -> USDC
  await page.getByRole('group', { name: 'Buy' }).getByRole('option', { name: 'USDC', exact: true }).click();

  // 2. Identical double submit out of order + 3. Edit mid-flight drops stale response
  let call = 0;
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  const pFirst = new Promise<void>((res) => { releaseFirst = res; });
  const pSecond = new Promise<void>((res) => { releaseSecond = res; });

  await page.route('**/api/v1/pair-pool-comparison', async (route) => {
    call += 1;
    const req = route.request().postDataJSON() as { sellMint: string; buyMint: string; windowMinutes: 15 | 60 };
    if (call === 1) {
      await pFirst;
      await route.fulfill({ json: pairDto(req.sellMint, req.buyMint, req.windowMinutes, { pools: [{ poolAddress: P1, dex: 'StaleDEX', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 10, minutesLed: 9, rank: 1 }, { poolAddress: P2, dex: 'Raydium', selectionOrder: 2, status: 'compared', failureReason: null, minutesWithData: 10, minutesLed: 1, rank: 2 }] }) });
      return;
    }
    if (call === 2) {
      await pSecond;
      await route.fulfill({ json: pairDto(req.sellMint, req.buyMint, req.windowMinutes, { pools: [{ poolAddress: P1, dex: 'WinnerDEX', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 12, minutesLed: 10, rank: 1 }, { poolAddress: P2, dex: 'Raydium', selectionOrder: 2, status: 'compared', failureReason: null, minutesWithData: 12, minutesLed: 2, rank: 2 }] }) });
      return;
    }
    if (call === 3) {
      await route.fulfill({ status: 502, json: { error: { code: 'UPSTREAM_UNAVAILABLE', message: 'Upstream unavailable', requestId: 'r3' } } });
      return;
    }
    if (call === 4) {
      await route.fulfill({ json: pairDto(req.sellMint, req.buyMint, req.windowMinutes, { status: 'partial', poolsChecked: 3, poolsCompared: 2, poolsFailed: 1, tieMinutes: 2, pools: [{ poolAddress: P1, dex: 'Orca', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 12, minutesLed: 5, rank: 1 }, { poolAddress: P2, dex: 'Raydium', selectionOrder: 2, status: 'compared', failureReason: null, minutesWithData: 12, minutesLed: 5, rank: 1 }, { poolAddress: P3, dex: 'Meteora', selectionOrder: 3, status: 'failed', failureReason: 'UPSTREAM_ERROR', minutesWithData: 0, minutesLed: 0, rank: null }] }) });
      return;
    }
    if (call === 5) {
      await route.fulfill({ json: pairDto(req.sellMint, req.buyMint, req.windowMinutes, { status: 'insufficient_data', ranked: false, insufficientReason: 'NO_POOLS', poolsChecked: 0, poolsCompared: 0, commonMinutes: 0, pools: [] }) });
      return;
    }
    if (call === 6) {
      await route.fulfill({ json: pairDto(req.sellMint, req.buyMint, req.windowMinutes, { status: 'insufficient_data', ranked: false, insufficientReason: 'NO_USABLE_POOLS', poolsChecked: 2, poolsCompared: 0, poolsFailed: 2, commonMinutes: 0, pools: [{ poolAddress: P1, dex: 'Orca', selectionOrder: 1, status: 'failed', failureReason: 'ORIENTATION_UNVERIFIED', minutesWithData: 0, minutesLed: 0, rank: null }, { poolAddress: P2, dex: 'Raydium', selectionOrder: 2, status: 'failed', failureReason: 'UPSTREAM_ERROR', minutesWithData: 0, minutesLed: 0, rank: null }] }) });
      return;
    }
    if (call === 7) {
      await route.fulfill({ json: pairDto(req.sellMint, req.buyMint, req.windowMinutes, { status: 'insufficient_data', ranked: false, insufficientReason: 'SINGLE_POOL', poolsChecked: 1, poolsCompared: 1, commonMinutes: 15, pools: [{ poolAddress: P1, dex: 'Orca', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 15, minutesLed: 0, rank: null }] }) });
      return;
    }
    await route.fulfill({ json: pairDto(req.sellMint, req.buyMint, req.windowMinutes, { status: 'insufficient_data', ranked: false, insufficientReason: 'LOW_COMMON_MINUTES', commonMinutes: 4, pools: [{ poolAddress: P1, dex: 'Orca', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 5, minutesLed: 0, rank: null }, { poolAddress: P2, dex: 'Raydium', selectionOrder: 2, status: 'compared', failureReason: null, minutesWithData: 4, minutesLed: 0, rank: null }] }) });
  });

  // Double submit same input -> first resolves after second -> only second (WinnerDEX) renders
  await page.getByRole('button', { name: 'Compare pools' }).click();
  await expect(page.getByText(/Comparing up to 3 pools/)).toBeVisible();

  const isMobile = (page.viewportSize()?.width ?? 1440) < 1024;
  await page.getByRole('button', { name: 'Compare pools' }).click();
  releaseSecond();
  await expect(page.getByText('WinnerDEX led in 10 of 12 comparable minutes')).toBeVisible();
  releaseFirst();
  await expect(page.getByText('StaleDEX')).toHaveCount(0);

  // Swap direction hides previous result until resubmitted
  if (isMobile) await page.getByRole('button', { name: 'Edit comparison' }).click();
  await page.getByRole('button', { name: 'Swap direction' }).click();
  await expect(page.getByText('WinnerDEX')).toHaveCount(0);
  await expect(page.getByText('Inputs updated')).toBeVisible();

  // Error + Retry with identical pair/direction/window
  await page.getByRole('button', { name: 'Compare pools' }).click();
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  await page.getByRole('button', { name: 'Retry' }).click();
  // Call 4: Partial + Tie
  await expect(page.getByText('Partial comparison · 1 pool(s) could not be loaded')).toBeVisible();
  await expect(page.getByText('2 minutes were tied (no lead credit awarded).')).toBeVisible();

  // Insufficient states (NO_POOLS, NO_USABLE_POOLS, SINGLE_POOL, LOW_COMMON_MINUTES)
  const cases = [
    ['SOL', 'JUP', 'No matching pool in the 3 pool results searched'],
    ['JUP', 'USDC', 'Pools were found but none had usable price data in this window'],
    ['RAY', 'SOL', 'One usable pool found for this pair'],
    ['BONK', 'USDC', 'Not enough data to rank pools'],
  ] as const;
  for (const [sellLabel, buyLabel, expectedText] of cases) {
    if (isMobile) await page.getByRole('button', { name: 'Edit comparison' }).click();
    await page.getByRole('group', { name: 'Sell' }).getByRole('option', { name: sellLabel, exact: true }).click();
    await page.getByRole('group', { name: 'Buy' }).getByRole('option', { name: buyLabel, exact: true }).click();
    await page.getByRole('button', { name: 'Compare pools' }).click();
    await expect(page.getByText(expectedText)).toBeVisible();
  }

  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

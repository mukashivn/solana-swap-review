import { expect, test } from '@playwright/test';

const SOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const POOL_1 = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
const POOL_2 = '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2';

test('user goes from Home to Compare Pools result in at most 4 interactions (SC-401)', async ({ page }) => {
  await page.route('**/api/v1/pair-pool-comparison', async (route) => {
    const req = route.request().postDataJSON() as { sellMint: string; buyMint: string; windowMinutes: number };
    await route.fulfill({
      json: {
        status: 'available',
        methodology: 'pair_minute_lead_v1',
        sellMint: req.sellMint,
        buyMint: req.buyMint,
        priceUnit: 'buy_per_sell',
        windowStart: '2026-01-01T10:00:00.000Z',
        windowEnd: '2026-01-01T10:15:00.000Z',
        requestedMinutes: req.windowMinutes,
        commonMinutes: 12,
        tieMinutes: 1,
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
          { poolAddress: POOL_1, dex: 'Orca', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 15, minutesLed: 8, rank: 1 },
          { poolAddress: POOL_2, dex: 'Raydium', selectionOrder: 2, status: 'compared', failureReason: null, minutesWithData: 12, minutesLed: 3, rank: 2 },
        ],
      },
    });
  });

  await page.goto('/');
  // 1: switch to Compare Pools tab
  await page.getByRole('tab', { name: 'Compare Pools' }).click();
  // 2: choose Sell token (SOL)
  const sellBox = page.getByRole('group', { name: 'Sell' });
  await sellBox.getByRole('option', { name: 'SOL', exact: true }).click();
  // 3: choose Buy token (USDC)
  const buyBox = page.getByRole('group', { name: 'Buy' });
  await buyBox.getByRole('option', { name: 'USDC', exact: true }).click();
  // 4: press Compare pools
  await page.getByRole('button', { name: 'Compare pools' }).click();

  await expect(page.getByText('Orca led in 8 of 12 comparable minutes')).toBeVisible();
  await expect(page.getByText('12 of 15 minutes had data across all 2 pools')).toBeVisible();
});

test('frequency and same-minute magnitude stay readable without horizontal scroll (US5, runs at 360/390/1440 projects)', async ({ page }) => {
    await page.route('**/api/v1/pair-pool-comparison', async (route) => {
      const req = route.request().postDataJSON() as { sellMint: string; buyMint: string; windowMinutes: number };
      await route.fulfill({
        json: {
          status: 'available', methodology: 'pair_minute_lead_v1', sellMint: req.sellMint, buyMint: req.buyMint,
          priceUnit: 'buy_per_sell', windowStart: '2026-01-01T10:00:00.000Z', windowEnd: '2026-01-01T10:15:00.000Z',
          requestedMinutes: req.windowMinutes, commonMinutes: 12, tieMinutes: 1, minimumCommonMinutes: 8,
          poolsChecked: 2, poolsCompared: 2, poolsFailed: 0, ranked: true, insufficientReason: null,
          notCompared: [],
          discovery: { sides: [{ side: 'sell', status: 'success', rowsSearched: 14 }], uniqueMatches: 2 },
          latestSharedMinute: {
            closedAt: '2026-01-01T10:14:00.000Z',
            pools: [
              { poolAddress: POOL_1, close: '57.123456789012', gapFromHighest: '0', isHighest: true },
              { poolAddress: POOL_2, close: '57.123456789011', gapFromHighest: '0.000000000001', isHighest: false },
            ],
          },
          singlePoolClose: null,
          pools: [
            { poolAddress: POOL_1, dex: 'Orca', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 15, minutesLed: 8, rank: 1 },
            { poolAddress: POOL_2, dex: 'Raydium', selectionOrder: 2, status: 'compared', failureReason: null, minutesWithData: 12, minutesLed: 3, rank: 2 },
          ],
        },
      });
    });

    await page.goto('/');
    await page.getByRole('tab', { name: 'Compare Pools' }).click();
    await page.getByRole('group', { name: 'Sell' }).getByRole('option', { name: 'SOL', exact: true }).click();
    await page.getByRole('group', { name: 'Buy' }).getByRole('option', { name: 'USDC', exact: true }).click();
    await page.getByRole('button', { name: 'Compare pools' }).click();

    await expect(page.getByText('How often each pool led')).toBeVisible();
    await expect(page.getByText('Price gap at the latest shared minute')).toBeVisible();
    await expect(page.getByText('USDC per 1 SOL')).toBeVisible();
    await expect(page.getByText('Highest', { exact: true })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
});

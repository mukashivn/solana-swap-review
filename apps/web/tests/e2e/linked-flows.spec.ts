import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { SYNTHETIC_WALLETS } from '../../../../services/worker/test/fixtures/syntheticProvider';

const P1 = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
const P2 = '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2';

test('linked flows: Wallet -> Detail -> Compare this pair over time (symbol-less) -> reload restores', async ({ page }) => {
  let pairSubmissions = 0;
  await page.route('**/api/v1/pair-pool-comparison', async (route) => {
    pairSubmissions += 1;
    const req = route.request().postDataJSON() as { sellMint: string; buyMint: string; windowMinutes: 15 | 60 };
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
        commonMinutes: 10,
        tieMinutes: 0,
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
          { poolAddress: P1, dex: 'Orca', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 12, minutesLed: 7, rank: 1 },
          { poolAddress: P2, dex: 'Raydium', selectionOrder: 2, status: 'compared', failureReason: null, minutesWithData: 10, minutesLed: 3, rank: 2 },
        ],
      },
    });
  });

  await page.goto('/');
  await page.getByLabel(/wallet address/i).fill(SYNTHETIC_WALLETS.active);
  await page.getByRole('button', { name: 'Analyze wallet' }).click();
  if ((page.viewportSize()?.width ?? 1440) < 1024) {
    await page.getByRole('listbox').getByRole('option').first().click();
  }
  await page.getByRole('button', { name: 'Compare this pair over time' }).click();

  await expect(page.getByRole('tab', { name: 'Compare Pools' })).toHaveAttribute('aria-selected', 'true');
  const comparePanel = page.getByRole('tabpanel', { name: 'Compare Pools' });
  await expect(comparePanel.getByRole('group', { name: 'Sell' })).toContainText(/Unknown token · [1-9A-HJ-NP-Za-km-z]{4}\.\.\.[1-9A-HJ-NP-Za-km-z]{4}/);
  await expect(comparePanel.getByRole('group', { name: 'Buy' })).toContainText(/Unknown token · [1-9A-HJ-NP-Za-km-z]{4}\.\.\.[1-9A-HJ-NP-Za-km-z]{4}/);
  expect(pairSubmissions).toBe(0);

  // Reloading URL restores exact prefill without auto-submit
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Compare Pools' })).toHaveAttribute('aria-selected', 'true');
  await expect(comparePanel.getByRole('group', { name: 'Sell' })).toContainText(/Unknown token · [1-9A-HJ-NP-Za-km-z]{4}\.\.\.[1-9A-HJ-NP-Za-km-z]{4}/);
  expect(pairSubmissions).toBe(0);

  // Submitting produces ranked result for prefilled symbol-less pair
  await page.getByRole('button', { name: 'Compare pools' }).click();
  await expect(page.getByText('Orca led in 7 of 10 comparable minutes')).toBeVisible();
  expect(pairSubmissions).toBe(1);

  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

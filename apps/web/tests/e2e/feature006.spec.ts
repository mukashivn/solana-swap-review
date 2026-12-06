import { expect, test } from '@playwright/test';
import { SYNTHETIC_WALLETS } from '../../../../services/worker/test/fixtures/syntheticProvider';
import type { PairComparisonRequest } from '../../src/lib/api/client';
import { FIXED_UTC, pairResult, POOL_A, POOL_B, POOL_UNVERIFIED } from '../feature005-fixtures';

// First trade from the offline wallet provider: quote sold, base received.
const SELL = 'p2Yicb86aZig616Eav2VWG9vuXR5mEqhtzshZYBxzsV';
const BUY = 'k7FaK87WHGVXzkaoHb7CdVPgkKDQhZ29VLDeBVbDfYn';

test('wallet-to-pair comparison discloses direction evidence, skipped ranks and historical units', async ({ page }) => {
  const requests: PairComparisonRequest[] = [];
  await page.route('**/api/v1/health', (route) => route.fulfill({
    json: { status: 'ok', features: { runtimePoolDirection: true } },
  }));
  await page.route('**/api/v1/pair-pool-comparison', (route) => {
    const request = route.request().postDataJSON() as PairComparisonRequest;
    requests.push(request);
    const pools = pairResult().pools;
    return route.fulfill({
      json: pairResult({
        sellMint: SELL,
        buyMint: BUY,
        pools: [
          { ...pools[0]!, directionSource: 'recorded' },
          { ...pools[1]!, directionSource: 'recent_swaps' },
        ],
        discovery: { sides: [{ side: 'sell', status: 'success', rowsSearched: 3 }], uniqueMatches: 3 },
        notCompared: [{ poolAddress: POOL_UNVERIFIED, dex: 'Meteora', reason: 'NO_RECENT_SWAPS' }],
        latestSharedMinute: {
          closedAt: FIXED_UTC,
          pools: [
            { poolAddress: POOL_A, close: '0.085', gapFromHighest: '0', isHighest: true },
            { poolAddress: POOL_B, close: '0.08', gapFromHighest: '0.005', isHighest: false },
          ],
        },
      }),
    });
  });

  await page.goto('/');
  await page.getByLabel(/wallet address/i).fill(SYNTHETIC_WALLETS.active);
  await page.getByRole('button', { name: 'Analyze wallet' }).click();
  await page.getByRole('listbox').getByRole('option').first().click();
  const detail = page.getByRole('region', { name: 'Trade Detail' });
  await expect(detail.getByText('Estimated vs prior pool close')).toBeVisible();
  await detail.getByRole('button', { name: 'Compare this pair over time' }).click();

  await expect(page.getByRole('note').filter({ hasText: 'Pools may be checked against recent swaps.' })).toBeVisible();
  expect(requests).toHaveLength(0);
  await page.getByRole('button', { name: 'Compare pools', exact: true }).click();
  const result = page.getByRole('region', { name: 'Pool comparison results' });
  await expect(result.getByRole('heading', { name: 'How often each pool led' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Some matching pools were not compared.' })).toHaveCount(1);
  expect(requests).toEqual([{ sellMint: SELL, buyMint: BUY, windowMinutes: 15 }]);

  const row = (dex: string) => result.getByRole('listitem').filter({ hasText: dex });
  await expect(row('Raydium (CLMM)').filter({ hasText: 'Direction from recorded evidence' })).toBeVisible();
  await expect(row('Orca').filter({ hasText: 'Direction checked from recent swaps' })).toBeVisible();
  await expect(row('Meteora').getByText('No recent swaps to check', { exact: false })).toBeVisible();
  await expect(row('Meteora').getByText('Try a 60-minute window.', { exact: false })).toBeVisible();
  await expect(row('Meteora')).not.toContainText(/Led in|#\d/);
  await expect(result.getByText('k7Fa...DfYn per 1 p2Yi...xzsV', { exact: false })).toBeVisible();
  await expect(result.getByText(/Historical close, not a live quote/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

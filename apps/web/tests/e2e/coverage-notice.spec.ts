import { expect, test } from '@playwright/test';
import { SYNTHETIC_WALLETS } from '../../../../services/worker/test/fixtures/syntheticProvider';

test('coverage explains unindexed pools and venues without hiding partial search', async ({page}) => {
  await page.goto('/');
  await page.getByLabel(/wallet address/i).fill(SYNTHETIC_WALLETS.partial);
  await page.getByRole('button', {name:'Analyze wallet'}).click();
  await expect(page.getByText('Swaps on venues or pools CoinGecko does not index will not appear.')).toBeVisible();
  await expect(page.getByText('Search was partial. Some indexed trades may be missing.')).toBeVisible();
  await expect(page.getByText('7-day coverage')).toBeVisible();
});

import { expect, test } from '@playwright/test';
import type { WalletTrades } from '../../src/features/wallet-review/types';
import { SYNTHETIC_WALLETS } from '../../../../services/worker/test/fixtures/syntheticProvider';

test('interleaved legs form one named group with flattened keyboard order', async ({page, context}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const pools: string[] = [];
  await page.route('**/api/v1/wallet-trades', async route => {
    const response = await route.fetch();
    const data = await response.json() as WalletTrades;
    // Create exactly three same-signature legs with a different row between them.
    const signature = data.trades[0].signature;
    data.trades[1].signature = data.trades[5].signature;
    data.trades[4].signature = signature;
    pools.push(data.trades[0].poolAddress!, data.trades[4].poolAddress!);
    await route.fulfill({response, json:data});
  });
  let posts = 0;
  page.on('request', request => { if (request.url().endsWith('/trade-analysis')) posts++; });
  await page.goto('/');
  await page.getByLabel(/wallet address/i).fill(SYNTHETIC_WALLETS.active);
  await page.getByRole('button', {name:'Analyze wallet'}).click();
  const list = page.getByRole('listbox');
  const group = list.getByRole('group', {name:/3 indexed legs/});
  await expect(group).toBeVisible();
  await expect(group.getByRole('option')).toHaveCount(3);
  expect(pools[0]).not.toBe(pools[1]);
  const routeMetrics = /\b(?:combined|aggregate|summed|route total|total route|route (?:price|gap|amount|estimate)|total (?:estimated )?USD)\b/i;
  await expect(group).not.toContainText(routeMetrics);
  // Only the group label and individual leg options may be rendered at group level.
  await expect(group.locator(':scope > :not([role=option])')).toHaveText(['3 indexed legs in this transaction']);
  const options = list.getByRole('option');
  const mobile = (page.viewportSize()?.width ?? 1440) < 1024;
  if (!mobile) await expect(page.getByText('Estimated vs prior pool close')).toBeVisible();
  const initial = posts;
  await group.getByRole('option').last().focus();
  await page.keyboard.press('ArrowDown'); await expect(options.nth(3)).toBeFocused();
  await page.keyboard.press('ArrowUp'); await expect(group.getByRole('option').last()).toBeFocused();
  await page.keyboard.press('End'); await expect(options.last()).toBeFocused();
  await page.keyboard.press('Home'); await expect(options.first()).toBeFocused();
  expect(posts).toBe(initial);
  await group.getByRole('option').last().press('Enter');
  await expect(page.getByRole('heading', {name:'Reference price unavailable'})).toBeVisible();
  expect(posts).toBe(initial + 1);
  const detail = page.getByRole('region', {name: 'Trade Detail'});
  async function copyPool(expected: string) {
    await expect(detail).not.toContainText(routeMetrics);
    await detail.getByRole('button', {name: 'Copy pool identifier'}).press('Enter');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
  }
  await copyPool(pools[1]);
  if (mobile) {
    await page.getByRole('button', {name:'Back to trades'}).click();
    await expect(group.getByRole('option').last()).toBeFocused();
  }
  await expect(page.getByText(/Copy token mint addresses/)).toBeVisible();
  await group.getByRole('option').first().press('Enter');
  await expect(detail.getByText('Estimated vs prior pool close')).toBeVisible();
  await copyPool(pools[0]);
  expect(posts).toBe(initial + (mobile ? 2 : 1));
});

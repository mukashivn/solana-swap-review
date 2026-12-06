import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { SYNTHETIC_WALLETS } from '../../../../services/worker/test/fixtures/syntheticProvider';

async function lookup(page: Page, wallet: string) {
  await page.getByLabel(/public.*(?:wallet|address)|wallet address/i).fill(wallet);
  await page.getByRole('button', { name: 'Analyze wallet' }).click();
}
const list = (page: Page) => page.getByRole('listbox');
const option = (page: Page, index: number) => list(page).getByRole('option').nth(index);
const attribution = (page: Page) => page.getByRole('link', { name: 'Powered by CoinGecko API' });
const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1440) < 1024;
async function select(page: Page, index: number) {
  if (isMobile(page) || index > 0) await option(page, index).click();
}
async function audit(page: Page) {
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
}

test.beforeEach(async ({ page }) => { await page.goto('/'); });

test('initial render, keyboard access, invalid input and empty wallet', async ({ page }) => {
  await expect(page.getByRole('heading', { name: 'Review recent Solana pool trades' })).toBeVisible();
  await expect(page.getByText('Prototype data')).toHaveCount(0);
  await audit(page);
  let submissions = 0;
  page.on('request', r => { if (r.url().endsWith('/wallet-trades')) submissions++; });
  const input = page.getByLabel(/public.*(?:wallet|address)|wallet address/i);
  await input.focus();
  await expect(input).toBeFocused();
  await input.fill('not-a-public-key');
  await input.press('Enter');
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  expect(submissions).toBe(0);
  await lookup(page, SYNTHETIC_WALLETS.empty);
  await expect(page.getByText(/no .*trades/i).first()).toBeVisible();
  expect(submissions).toBe(1);
});

test('available benchmark, attribution, adaptive navigation and accessibility', async ({ page }) => {
  await lookup(page, SYNTHETIC_WALLETS.active);
  await expect(list(page)).toBeVisible();
  await expect(attribution(page).first()).toHaveAttribute('href', 'https://www.coingecko.com/en/api/');
  await audit(page);
  if (isMobile(page)) {
    await option(page, 0).focus();
    await option(page, 0).press('Enter');
  } else {
    await expect(option(page, 0)).toHaveAttribute('aria-selected', 'true');
  }
  await expect(page.getByText('Estimated vs prior pool close')).toBeVisible();
  const formula = page.locator('summary').filter({ hasText: 'How this is calculated' });
  await formula.focus();
  await formula.press('Enter');
  await expect(formula.locator('..')).toHaveAttribute('open', '');
  await expect(page.getByRole('link', { name: /Solana Explorer/i })).toHaveAttribute('href', /https:\/\/explorer\.solana\.com\/tx\//);
  await expect(attribution(page).last()).toHaveAttribute('href', 'https://www.coingecko.com/en/api/');
  await audit(page);
  if (isMobile(page)) {
    await page.getByRole('button', { name: /back/i }).click();
    await expect(list(page)).toBeVisible();
  } else await expect(list(page)).toBeVisible();
});

test('detail stays in view after selecting a trade far down a long list', async ({ page }) => {
  await lookup(page, SYNTHETIC_WALLETS.capped);
  const last = list(page).getByRole('option').last();
  await last.scrollIntoViewIfNeeded();
  await last.click();
  // Mobile replaces the hidden list with the detail view, so the row is no longer exposed.
  if (!isMobile(page)) await expect(last).toHaveAttribute('aria-selected', 'true');
  const heading = page.getByRole('heading', { name: 'Trade Detail' });
  if (isMobile(page)) await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  await expect(page.getByText(/Estimated vs prior pool close|Reference price unavailable/).first()).toBeInViewport();
  await audit(page);
});

test('unavailable benchmark still shows trade evidence', async ({ page }) => {
  await lookup(page, SYNTHETIC_WALLETS.active);
  const response = await page.request.post('/api/v1/wallet-trades', { data: { walletAddress: SYNTHETIC_WALLETS.active } });
  expect(response.ok()).toBe(true);
  const idx = (await response.json()).trades.findIndex((row: { poolAddress: string | null }) => row.poolAddress === null);
  expect(idx).toBeGreaterThan(-1);
  await select(page, idx);
  await expect(page.getByText('Reference price unavailable')).toBeVisible();
  await expect(page.getByRole('link', { name: /Solana Explorer/i })).toBeVisible();
  await expect(page.getByRole('button', { name: /copy.*signature/i })).toBeVisible();
});

test('stale trade can refresh its list', async ({ page }) => {
  await page.route('**/api/v1/trade-analysis', route => route.fulfill({ status: 404, json: { error: { code: 'TRADE_NOT_FOUND', message: 'Trade no longer present.', requestId: 'e2e-stale' } } }), { times: 1 });
  await lookup(page, SYNTHETIC_WALLETS.active);
  await select(page, 0);
  const refresh = page.getByRole('button', { name: 'Refresh trade list' });
  await expect(refresh).toBeVisible();
  await Promise.all([page.waitForResponse(r => r.url().endsWith('/wallet-trades') && r.ok()), refresh.click()]);
  await expect(list(page)).toBeVisible();
});

test('one temporary lookup error can be retried', async ({ page }) => {
  await page.route('**/api/v1/wallet-trades', route => route.fulfill({ status: 504, json: { error: { code: 'UPSTREAM_TIMEOUT', message: 'CoinGecko timed out.', requestId: 'e2e-timeout' } } }), { times: 1 });
  await lookup(page, SYNTHETIC_WALLETS.active);
  const retry = page.getByRole('button', { name: 'Retry' });
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(list(page)).toBeVisible();
});


test('unknown mints can be copied from the list without selecting a trade', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const response = await page.request.post('/api/v1/wallet-trades', { data: { walletAddress: SYNTHETIC_WALLETS.active } });
  expect(response.ok()).toBe(true);
  const mint: string = (await response.json()).trades[0].tokenIn.mint;
  await lookup(page, SYNTHETIC_WALLETS.active);
  const short = `${mint.slice(0, 4)}...${mint.slice(-4)}`;
  await page.locator('summary').filter({ hasText: 'Copy token mint addresses' }).click();
  const copy = page.getByRole('button', { name: `Copy mint ${short}`, exact: true });
  await copy.click();
  await expect(page.getByText(`Copied mint ${short}.`)).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(mint);
  await audit(page);
});

test('provider throttling and disabled service are not shown as empty', async ({ page }) => {
  await lookup(page, SYNTHETIC_WALLETS.throttled);
  await expect(page.getByRole('alert')).toContainText('Wait 21 seconds');
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  await page.getByRole('button', { name: 'Change wallet' }).click();
  await lookup(page, SYNTHETIC_WALLETS.auth);
  await expect(page.getByRole('alert')).toContainText('Live analysis is currently offline');
  await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
});

test('manual refresh re-fetches the recent pool trade list', async ({ page }) => {
  await lookup(page, SYNTHETIC_WALLETS.active);
  await expect(list(page)).toBeVisible();
  let refetches = 0;
  page.on('request', r => { if (r.url().endsWith('/wallet-trades')) refetches++; });
  await expect(page.locator('.list-heading').getByText(/^Updated (just now|\d+[smhd] ago)$/)).toBeVisible();
  const refresh = page.getByRole('button', { name: 'Refresh trades' });
  await expect(refresh).toBeVisible();
  await refresh.click();
  await expect(list(page)).toBeVisible();
  expect(refetches).toBe(1);
  await audit(page);
});

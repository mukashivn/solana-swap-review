import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { SYNTHETIC_COMPARISON_TRADE_IDS, SYNTHETIC_TRADE_IDS, SYNTHETIC_WALLETS } from '../../../../services/worker/test/fixtures/syntheticProvider';

const mode = process.env.PLAYWRIGHT_POOL_COMPARISON_MODE ?? 'on';
const endpoint = '/api/v1/pool-comparison';
const actionName = 'Compare with another pool of the same pair';
const action = (page: Page) => page.getByRole('button', { name: actionName, exact: true });

async function selectTrade(page: Page, tradeId: string, wallet = SYNTHETIC_WALLETS.active as string) {
  await page.goto('/');
  const listed = await page.request.post('/api/v1/wallet-trades', { data: { walletAddress: wallet } });
  expect(listed.ok()).toBe(true);
  const { trades } = await listed.json() as { trades: { id: string }[] };
  const index = trades.findIndex(trade => trade.id === tradeId);
  expect(index).toBeGreaterThanOrEqual(0);
  await page.getByLabel(/public.*(?:wallet|address)|wallet address/i).fill(wallet);
  await page.getByRole('button', { name: 'Analyze wallet' }).click();
  const row = page.getByRole('listbox').getByRole('option').nth(index);
  await row.focus();
  await row.press('Enter');
}

async function expectLayout(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations).toEqual([]);
}

test('configured health, explicit comparison, evidence and keyboard navigation', async ({ page }) => {
  const health = await page.request.get('/api/v1/health');
  expect(health.ok()).toBe(true);
  expect(await health.json()).toEqual(mode === 'on' ? { status: 'ok', features: { poolComparison: true } } : { status: 'ok' });
  const submissions: unknown[] = [];
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === endpoint) submissions.push(request.postDataJSON()); });
  const body = { walletAddress: SYNTHETIC_WALLETS.active, tradeId: SYNTHETIC_TRADE_IDS.buyWorse };
  await selectTrade(page, body.tradeId);
  const primary = page.getByRole('region', { name: 'Estimated vs prior pool close' });
  await expect(primary).toBeVisible();
  if (mode === 'off') {
    await expect(action(page)).toHaveCount(0);
    expect(submissions).toEqual([]);
    const direct = await page.request.post(endpoint, { data: body });
    expect(direct.status()).toBe(404);
    expect(await direct.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    await expectLayout(page);
    return;
  }

  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**${endpoint}`, async route => { await paused; await route.continue(); });
  const button = action(page);
  await expect(button).toBeVisible();
  expect(submissions).toEqual([]);
  await button.focus();
  await expect(button).toBeFocused();
  await button.press('Enter');
  try {
    await expect(page.getByRole('region', { name: 'Same-pair comparison', exact: true }).getByRole('status'))
      .toHaveText('Comparing pools…');
  } finally { release(); }
  const heading = page.getByRole('heading', { name: 'Same-pair comparison · best alternative' });
  await expect(heading).toBeVisible();
  await expect(heading).toBeFocused();
  expect(submissions).toEqual([{ ...body, comparisonVersion: 2 }]);
  await expect(primary).toBeVisible();
  const section = heading.locator('xpath=ancestor::section[1]');
  const mobileSummary = section.locator('summary.mobile-price-summary');
  if (await mobileSummary.isVisible()) await mobileSummary.click();
  await expect(section.getByText('Your fill price', { exact: true })).toBeVisible();
  await expect(section.getByText('Best alternative prior close', { exact: true })).toBeVisible();
  await expect(section.getByRole('link', { name: 'Powered by CoinGecko API' })).toHaveAttribute('href', 'https://www.coingecko.com/en/api/');
  await expect(section.locator('a[href*="/address/"]')).toHaveCount(2);
  await expect(section.locator('a[href*="/tx/"]')).toHaveCount(1);
  await expect(section).not.toContainText(/\bUSD\b|\$/);
  await expect(section.getByRole('status').filter({ hasText: 'Same-pair comparison ready.' })).toHaveCount(1);
  await expect(section.getByRole('button', { name: 'Copy executed pool address' })).toBeVisible();
  const disclosure = section.locator('summary').filter({ hasText: 'How this comparison works' });
  await disclosure.focus();
  await disclosure.press('Enter');
  await expect(disclosure.locator('..')).toHaveAttribute('open', '');
  await expect(section).toContainText(/most favorable closing price at the exact benchmark minute/i);
  await expect(section.getByText('(10.2 ÷ 10 − 1) × 10,000 = +200.0 bps', { exact: true })).toBeVisible();
  await expect(section.getByText('(10.2 ÷ 9.8 − 1) × 10,000 = +408.2 bps', { exact: true })).toBeVisible();
  await expect(section.getByText('(10 ÷ 9.8 − 1) × 10,000 = +204.1 bps', { exact: true })).toBeVisible();
  await expectLayout(page);
  await disclosure.press('Enter');
  await expect(disclosure.locator('..')).not.toHaveAttribute('open', '');
  await expect(disclosure).toBeFocused();
});

test('no usable benchmark hides comparison without changing detail', async ({ page }) => {
  let requested = false;
  page.on('request', request => { if (new URL(request.url()).pathname === endpoint) requested = true; });
  await selectTrade(page, SYNTHETIC_TRADE_IDS.noPool);
  await expect(page.getByText('Reference price unavailable', { exact: true })).toBeVisible();
  await expect(action(page)).toHaveCount(0);
  expect(requested).toBe(false);
});

test('comparison failures and explicit retry leave the original benchmark intact', async ({ page }) => {
  test.skip(mode !== 'on', 'Comparison is intentionally hidden in off mode');
  await selectTrade(page, SYNTHETIC_TRADE_IDS.buyWorse);
  const primary = page.getByRole('region', { name: 'Estimated vs prior pool close' });
  await expect(primary).toBeVisible();
  const body = { walletAddress: SYNTHETIC_WALLETS.active, tradeId: SYNTHETIC_TRADE_IDS.buyWorse };
  const actual = await page.request.post(endpoint, { data: body });
  expect(actual.ok()).toBe(true);
  const { trade } = await actual.json();
  const primaryText = await primary.textContent();
  const usd = primary.getByText('Approximate USD difference:', { exact: false });
  await expect(usd).toContainText('$0.50');
  let requests = 0;
  await page.route(`**${endpoint}`, async route => {
    requests++;
    if (requests === 1) return route.fulfill({ json: { trade, comparison: { status: 'unavailable', reason: 'PEER_DATA_UNAVAILABLE' } } });
    if (requests === 2) return route.fulfill({ status: 429, headers: { 'Retry-After': '60' }, json: {
      error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait before trying again.', requestId: 'fixture-rate-limit' },
    } });
    return route.fulfill({ status: 503, json: {
      error: { code: 'SERVICE_UNAVAILABLE', message: 'Live analysis is currently offline.', requestId: 'fixture-offline' },
    } });
  });

  await action(page).click();
  const notice = page.getByText('Some alternative pool data could not be loaded', { exact: true });
  await expect(notice).toBeVisible();
  const section = page.getByRole('region', { name: 'Same-pair comparison', exact: true });
  await expect(section.getByText('Best alternative prior close', { exact: true })).toHaveCount(0);
  const disclosure = section.locator('summary').filter({ hasText: 'How this comparison works' });
  await disclosure.press('Enter');
  await expect(disclosure.locator('..')).toHaveAttribute('open', '');
  await expect(section).toContainText(/Historical closing prices/i);
  await expect(section).not.toContainText(/× 10,000/);
  await section.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(section.getByText('Rate limit reached', { exact: true })).toBeVisible();
  await expect(section.getByText('Wait 60 seconds before retrying.', { exact: true })).toBeVisible();
  await section.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(section.getByText('Live analysis is currently offline', { exact: true })).toBeVisible();
  await expect(section.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
  expect(await primary.textContent()).toBe(primaryText);
  await expect(usd).toContainText('$0.50');
  expect(requests).toBe(3);
});

const unavailableFixtures = [
  [SYNTHETIC_COMPARISON_TRADE_IDS.noPeer, 'No other pool with this exact pair was found in the checked candidates.'],
  [SYNTHETIC_COMPARISON_TRADE_IDS.noAligned, 'No comparable pool had data for this minute'],
  [SYNTHETIC_COMPARISON_TRADE_IDS.throttled, 'Some alternative pool data could not be loaded'],
] as const;

for (const [tradeId, notice] of unavailableFixtures) {
  test(`synthetic ${tradeId} shows its own unavailable reason`, async ({ page }) => {
    test.skip(mode !== 'on', 'Comparison is intentionally hidden in off mode');
    await selectTrade(page, tradeId, SYNTHETIC_WALLETS.comparison);
    await action(page).click();
    await expect(page.getByText(notice, { exact: true })).toBeVisible();
    await expect(page.getByText('Estimated vs prior pool close')).toBeVisible();
    await expect(page.getByText('Best alternative prior close', { exact: true })).toHaveCount(0);
  });
}

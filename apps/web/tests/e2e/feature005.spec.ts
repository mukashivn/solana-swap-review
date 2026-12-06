import { expect, test, type Page } from '@playwright/test';
import { SYNTHETIC_WALLETS } from '../../../../services/worker/test/fixtures/syntheticProvider';

// Local, test-only fixtures: every response below is synthetic and never leaves the browser route mocks.
const POOL_1 = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
const POOL_2 = '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2';
const POOL_3 = '3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv';
const BASE_MINT = 'k7FaK87WHGVXzkaoHb7CdVPgkKDQhZ29VLDeBVbDfYn';
const QUOTE_MINT = 'p2Yicb86aZig616Eav2VWG9vuXR5mEqhtzshZYBxzsV';
const REF = 'R'.repeat(22);

async function startCompare(page: Page, sell: string, buy: string) {
  await page.goto('/');
  await page.getByRole('tab', { name: 'Compare Pools' }).click();
  await page.getByRole('group', { name: 'Sell' }).getByRole('option', { name: sell, exact: true }).click();
  await page.getByRole('group', { name: 'Buy' }).getByRole('option', { name: buy, exact: true }).click();
  await page.getByRole('button', { name: 'Compare pools' }).click();
}

test('unverified pools are disclosed as found, not compared, with an honest scope (US1/US2)', async ({ page }) => {
  await page.route('**/api/v1/pair-pool-comparison', async (route) => {
    const req = route.request().postDataJSON() as { sellMint: string; buyMint: string; windowMinutes: number };
    await route.fulfill({
      json: {
        status: 'insufficient_data', methodology: 'pair_minute_lead_v1', sellMint: req.sellMint, buyMint: req.buyMint,
        priceUnit: 'buy_per_sell', windowStart: '2026-01-01T10:00:00.000Z', windowEnd: '2026-01-01T10:15:00.000Z',
        requestedMinutes: req.windowMinutes, commonMinutes: 0, tieMinutes: 0, minimumCommonMinutes: 8,
        poolsChecked: 0, poolsCompared: 0, poolsFailed: 0, ranked: false, insufficientReason: 'NO_VERIFIED_POOLS',
        notCompared: [
          { poolAddress: POOL_1, dex: 'Orca', reason: 'ORIENTATION_UNVERIFIED' },
          { poolAddress: POOL_2, dex: 'Raydium', reason: 'ORIENTATION_UNVERIFIED' },
        ],
        discovery: { sides: [{ side: 'sell', status: 'success', rowsSearched: 20 }, { side: 'buy', status: 'success', rowsSearched: 20 }], uniqueMatches: 2 },
        latestSharedMinute: null, singlePoolClose: null, pools: [],
      },
    });
  });
  await startCompare(page, 'SOL', 'USDT');

  await expect(page.getByRole('heading', { name: /Found 2 matching pools, none with a verified price direction yet/ })).toBeVisible();
  await expect(page.getByText('Found, not compared (2)')).toBeVisible();
  await expect(page.getByText(/not failed requests/)).toBeVisible();
  await expect(page.getByText(/Searched 40 pool results/)).toBeVisible();
  // Unverified pools are never ranked and never claim a live quote or savings.
  await expect(page.getByText(/led in \d+ of \d+ comparable minutes/i)).toHaveCount(0);
  await expect(page.getByText(/savings|you would have/i)).toHaveCount(0);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('frequency leader and highest price at the latest shared minute are shown separately (US5)', async ({ page }) => {
  await page.route('**/api/v1/pair-pool-comparison', async (route) => {
    const req = route.request().postDataJSON() as { sellMint: string; buyMint: string; windowMinutes: number };
    await route.fulfill({
      json: {
        status: 'available', methodology: 'pair_minute_lead_v1', sellMint: req.sellMint, buyMint: req.buyMint,
        priceUnit: 'buy_per_sell', windowStart: '2026-01-01T10:00:00.000Z', windowEnd: '2026-01-01T10:15:00.000Z',
        requestedMinutes: req.windowMinutes, commonMinutes: 12, tieMinutes: 0, minimumCommonMinutes: 8,
        poolsChecked: 3, poolsCompared: 3, poolsFailed: 0, ranked: true, insufficientReason: null,
        notCompared: [],
        discovery: { sides: [{ side: 'sell', status: 'success', rowsSearched: 10 }, { side: 'buy', status: 'success', rowsSearched: 10 }], uniqueMatches: 3 },
        latestSharedMinute: {
          closedAt: '2026-01-01T10:14:00.000Z',
          pools: [
            { poolAddress: POOL_2, close: '57.2', gapFromHighest: '0', isHighest: true },
            { poolAddress: POOL_1, close: '57.1', gapFromHighest: '0.1', isHighest: false },
            { poolAddress: POOL_3, close: '56.9', gapFromHighest: '0.3', isHighest: false },
          ],
        },
        singlePoolClose: null,
        pools: [
          { poolAddress: POOL_1, dex: 'Orca', selectionOrder: 1, status: 'compared', failureReason: null, minutesWithData: 15, minutesLed: 7, rank: 1 },
          { poolAddress: POOL_2, dex: 'Raydium', selectionOrder: 2, status: 'compared', failureReason: null, minutesWithData: 15, minutesLed: 4, rank: 2 },
          { poolAddress: POOL_3, dex: 'Raydium (CLMM)', selectionOrder: 3, status: 'compared', failureReason: null, minutesWithData: 15, minutesLed: 1, rank: 3 },
        ],
      },
    });
  });
  await startCompare(page, 'SOL', 'USDC');

  // Orca led most minutes (frequency), yet Raydium has the highest close at the latest shared minute (magnitude).
  await expect(page.getByRole('heading', { name: /Orca led in 7 of 12 comparable minutes/ })).toBeVisible();
  await expect(page.getByText('How often each pool led')).toBeVisible();
  await expect(page.getByText('Price gap at the latest shared minute')).toBeVisible();
  await expect(page.getByText('USDC per 1 SOL')).toBeVisible();
  await expect(page.getByText('Highest', { exact: true })).toHaveCount(1);
  await expect(page.getByText(/not a live quote/i).first()).toBeVisible();
});

async function openWallet(page: Page) {
  await page.goto('/');
  await page.getByLabel(/wallet address/i).fill(SYNTHETIC_WALLETS.active);
  await page.getByRole('button', { name: 'Analyze wallet' }).click();
}

async function withMetadataRef(page: Page) {
  await page.route('**/api/v1/wallet-trades', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as object;
    await route.fulfill({ response, json: { ...body, metadataRef: REF } });
  });
}

test('wallet Inspect stays usable while token labels load late, then labels appear next to the shortened mint (US4)', async ({ page }) => {
  await withMetadataRef(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let metadataCalls = 0;
  await page.route('**/api/v1/token-metadata', async (route) => {
    metadataCalls += 1;
    await gate;
    await route.fulfill({
      json: { labels: [
        { mint: BASE_MINT, symbol: 'BASE', name: 'Base Token', source: 'provider' },
        { mint: QUOTE_MINT, symbol: 'QUOTE', name: 'Quote Token', source: 'provider' },
      ] },
    });
  });
  await openWallet(page);

  const firstTrade = page.getByRole('listbox').getByRole('option').first();
  await expect(firstTrade).toBeVisible();
  await expect(firstTrade).toContainText('Unknown token');
  // Inspect works while the label request is still pending.
  await firstTrade.click();
  const detail = page.getByRole('region', { name: 'Trade Detail' });
  await expect(detail.getByText('Estimated vs prior pool close')).toBeVisible();
  if ((page.viewportSize()?.width ?? 1440) < 1024) await page.getByRole('button', { name: 'Back to trades' }).click();

  release();
  await expect(firstTrade).toContainText('BASE');
  await expect(firstTrade).toContainText('QUOTE');
  // The shortened mint stays visible beside a provider label so a look-alike symbol cannot hide the mint.
  await expect(firstTrade).toContainText('k7Fa...DfYn');
  expect(metadataCalls).toBe(1);
});

test('wallet Inspect works when the token label lookup fails, with no error shown for it (US4)', async ({ page }) => {
  await withMetadataRef(page);
  await page.route('**/api/v1/token-metadata', (route) =>
    route.fulfill({ status: 503, json: { error: { code: 'UPSTREAM_THROTTLED', message: 'Busy.', requestId: 'e2e-metadata' } } }),
  );
  const metadataResponse = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/v1/token-metadata');
  await openWallet(page);
  expect((await metadataResponse).status()).toBe(503);

  const firstTrade = page.getByRole('listbox').getByRole('option').first();
  await expect(firstTrade).toBeVisible();
  await expect(firstTrade).toContainText('Unknown token');
  await expect(firstTrade).toContainText('k7Fa...DfYn');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await firstTrade.click();
  await expect(page.getByRole('region', { name: 'Trade Detail' }).getByText('Estimated vs prior pool close')).toBeVisible();
});

test('provider labels carry from Review Wallet into Compare Pools via "Compare this pair over time" (US4)', async ({ page }) => {
  await withMetadataRef(page);
  await page.route('**/api/v1/token-metadata', (route) =>
    route.fulfill({
      json: { labels: [
        { mint: BASE_MINT, symbol: 'BASE', name: 'Base Token', source: 'provider' },
        { mint: QUOTE_MINT, symbol: 'QUOTE', name: 'Quote Token', source: 'provider' },
      ] },
    }),
  );
  await openWallet(page);
  const firstTrade = page.getByRole('listbox').getByRole('option').first();
  await expect(firstTrade).toContainText('BASE');
  await firstTrade.click();
  const detail = page.getByRole('region', { name: 'Trade Detail' });
  await expect(detail.getByText('Estimated vs prior pool close')).toBeVisible();
  await detail.getByRole('button', { name: /Compare this pair over time/ }).click();

  const sell = page.getByRole('group', { name: 'Sell' });
  const buy = page.getByRole('group', { name: 'Buy' });
  await expect(sell.locator('.picker-chip')).toContainText(/QUOTE · p2Yi\.\.\.xzsV|BASE · k7Fa\.\.\.DfYn/);
  await expect(buy.locator('.picker-chip')).toContainText(/QUOTE · p2Yi\.\.\.xzsV|BASE · k7Fa\.\.\.DfYn/);
  await expect(page.locator('.picker-chip', { hasText: 'Unknown token' })).toHaveCount(0);
});

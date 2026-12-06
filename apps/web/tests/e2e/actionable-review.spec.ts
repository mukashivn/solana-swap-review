import AxeBuilder from '@axe-core/playwright';
import type { AnalysisRequest } from '../../src/lib/api/client';
import type { PoolTrade, WalletTrades } from '../../src/features/wallet-review/types';
import { available } from '../review-fixtures';
import { expect, test } from '@playwright/test';
import { SYNTHETIC_TRADE_IDS, SYNTHETIC_WALLETS } from '../../../../services/worker/test/fixtures/syntheticProvider';

test('explicit review uses the existing POST, bounds the sample and opens snapshots without fetching', async ({page}) => {
  const bodies: unknown[] = [];
  page.on('request', request => { if (request.url().endsWith('/trade-analysis')) { expect(request.method()).toBe('POST'); bodies.push(request.postDataJSON()); } });
  await page.goto('/');
  await page.getByLabel(/wallet address/i).fill(SYNTHETIC_WALLETS.active);
  await page.getByRole('button', {name:'Analyze wallet'}).click();
  await expect(page.getByRole('listbox')).toBeVisible();
  const mobile = (page.viewportSize()?.width ?? 1440) < 1024;
  if (!mobile) await expect(page.getByText('Estimated vs prior pool close')).toBeVisible();
  expect(bodies).toHaveLength(mobile ? 0 : 1);
  await page.getByRole('button', {name:'Review up to 5 recent pool trades'}).click();
  await expect(page.getByText(/Review (?:complete|partial)/)).toBeVisible();
  const sample = page.getByRole('list', {name:'Sample outcomes'});
  const open = sample.getByRole('button');
  await expect(open).toHaveCount(5);
  await expect(sample.getByRole('link', {name:/Solana Explorer/})).toHaveCount(5);
  expect(bodies.length).toBeLessThanOrEqual(5);
  for (const b of bodies) expect(b).toEqual({walletAddress: SYNTHETIC_WALLETS.active, tradeId:expect.any(String)});
  expect((await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze()).violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  const calls = bodies.length;
  for (let i = 0; i < 5; i++) {
    await open.nth(i).click(); await expect(page.getByRole('heading', {name:'Trade Detail'})).toBeVisible();
    if (mobile) { await page.getByRole('button', {name:'Back to trades'}).click(); await expect(open.nth(i)).toBeFocused(); }
  }
  expect(bodies).toHaveLength(calls);
});

for (const [mode, copy] of [
  ['partial', 'Review stopped early. Rate limit reached.'],
  ['none', 'No comparison was available for this sample.'],
  ['neutral', 'No available comparison in this sample shows an adverse gap at display precision.'],
] as const) {
  test(`review reports ${mode} results and does not infer missing comparisons`, async ({page}) => {
    const mobile = (page.viewportSize()?.width ?? 1440) < 1024;
    test.skip(!mobile && mode === 'partial', 'Desktop preloads one legitimate result; the mobile case isolates the stop signal.');
    let posts = 0;
    await page.route('**/api/v1/trade-analysis', async route => {
      const position = ++posts;
      if (mode === 'partial' && position === 1) {
        await route.fulfill({status:429, headers:{'Retry-After':'3'}, json:{error:{code:'RATE_LIMITED',message:'Rate limit reached.',requestId:'fixture-review'}}});
      } else if (mode === 'none') {
        const original = await route.fetch();
        const body = await original.json();
        await route.fulfill({json:{...body, analysis:{status:'unavailable', reason:'NO_POOL'}}});
      } else if (mode === 'neutral') {
        const original = await route.fetch();
        const body = await original.json();
        await route.fulfill({json:body.analysis?.status === 'available' ? {...body, analysis:{...body.analysis,gapBps:'0.049'}} : body});
      } else await route.continue();
    });
    await page.goto('/');
    await page.getByLabel(/wallet address/i).fill(SYNTHETIC_WALLETS.active);
    await page.getByRole('button', {name:'Analyze wallet'}).click();
    await page.getByRole('button', {name:'Review up to 5 recent pool trades'}).click();
    await expect(page.getByText(/Review (?:complete|partial)/)).toBeVisible();
    await expect(page.getByText(copy, {exact:mode !== 'partial'})).toBeVisible();
    if (mode === 'partial') {
      expect(posts).toBeLessThanOrEqual(3);
      const skipped = page.getByRole('list', {name:'Sample outcomes'}).getByRole('listitem').filter({hasText:'Not analysed.'}).first();
      await skipped.getByRole('button', { name: 'Open review' }).click();
      const before = posts;
      await page.getByRole('button', {name:'Analyse this trade'}).click();
      await expect.poll(() => posts).toBe(before + 1);
    } else await expect(page.getByRole('heading', {name:'Largest adverse gaps in this sample'})).toHaveCount(0);
  });
}

for (const replacement of ['refresh', 'change wallet'] as const) {
  test(`late analysis does not repopulate the review after ${replacement}`, async ({page}) => {
    test.skip((page.viewportSize()?.width ?? 1440) >= 1024, 'Mobile keeps analysis dispatch explicit.');
    let release!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    let posts = 0;
    await page.route('**/api/v1/trade-analysis', async route => {
      posts++;
      await delayed;
      await route.fulfill({status:404, json:{error:{code:'TRADE_NOT_FOUND', message:'Stale', requestId:'late-fixture'}}}).catch(() => {});
    });
    await page.goto('/');
    const input = page.getByLabel(/wallet address/i);
    await input.fill(SYNTHETIC_WALLETS.active);
    await page.getByRole('button', {name:'Analyze wallet'}).click();
    const start = page.getByRole('button', {name:'Review up to 5 recent pool trades'});
    try {
      await start.click();
      await expect(start).toBeDisabled();
      await expect(page.getByRole('progressbar')).toHaveAttribute('max','5');
      await expect.poll(() => posts).toBe(2);
      if (replacement === 'refresh') {
        await page.getByRole('button', {name:'Refresh trades'}).click();
        await expect(start).toBeEnabled();
      } else {
        await page.getByRole('button', {name:'Change wallet'}).click();
        await input.fill(SYNTHETIC_WALLETS.empty);
        await page.getByRole('button', {name:'Analyze wallet'}).click();
        await expect(page.getByRole('heading', {name:'No recent pool trades'})).toBeVisible();
      }
    } finally { release(); }
    await expect(page.getByRole('list', {name:'Sample outcomes'})).toHaveCount(0);
    expect(posts).toBe(2);
  });
}

test('opening a recorded service outage sends no POST until explicit retry', async ({page}) => {
  const target = SYNTHETIC_TRADE_IDS.sellWorse;
  const posts: string[] = [];
  await page.route('**/api/v1/trade-analysis', async route => {
    const {tradeId} = route.request().postDataJSON() as AnalysisRequest;
    const firstFailure = tradeId === target && !posts.includes(target);
    posts.push(tradeId);
    if (firstFailure) {
      await route.fulfill({status: 503, json: {error: {code: 'SERVICE_UNAVAILABLE', message: 'Offline', requestId: 'fixture-offline'}}});
    } else await route.continue();
  });
  await page.goto('/');
  await page.getByLabel(/wallet address/i).fill(SYNTHETIC_WALLETS.active);
  await page.getByRole('button', {name: 'Analyze wallet'}).click();
  if ((page.viewportSize()?.width ?? 1440) >= 1024) await expect(page.getByText('Estimated vs prior pool close')).toBeVisible();
  await page.getByRole('button', {name: 'Review up to 5 recent pool trades'}).click();
  await expect(page.getByText(/Review (?:complete|partial)/)).toBeVisible();
  const row = page.getByRole('list', {name: 'Sample outcomes'}).getByRole('listitem').filter({has: page.getByText('Live analysis is currently offline.', {exact: true})});
  const before = [...posts];
  await row.getByRole('button', { name: 'Open review' }).click();
  const detail = page.getByRole('region', {name: 'Trade Detail'});
  await expect(detail.getByRole('heading', {name: 'Live analysis is currently offline'})).toBeVisible();
  expect(posts).toEqual(before);
  await detail.getByRole('button', {name: 'Retry', exact: true}).press('Enter');
  await expect(detail.getByText('Estimated vs prior pool close')).toBeVisible();
  expect(posts).toEqual([...before, target]);
});

test('ranks positive displayed gaps with per-row estimates and evidence inside review', async ({page}) => {
  const ids = SYNTHETIC_TRADE_IDS;
  const rows = new Map<string, PoolTrade>();
  await page.route('**/api/v1/wallet-trades', async route => {
    const response = await route.fetch();
    const body = await response.json() as WalletTrades;
    const trades = body.trades.map((trade, i) => i === 2 ? {...trade, signature: body.trades[5].signature} : trade);
    for (const trade of trades) rows.set(trade.id, trade);
    await route.fulfill({response, json: {...body, trades}});
  });
  const comparisons = new Map<string, [gap: string, volume: string | null]>([
    [ids.buyWorse, ['12.34', '1000']], [ids.sellWorse, ['24.16', null]],
    [ids.sellBetter, ['24.19', '1000']], [ids.noPool, ['0.049', '1000']],
    [ids.unsupportedPair, ['10.01', '10']],
  ]);
  await page.route('**/api/v1/trade-analysis', async route => {
    const {tradeId} = route.request().postDataJSON() as AnalysisRequest;
    const [gap, reportedVolumeUsd] = comparisons.get(tradeId)!;
    const trade = {...rows.get(tradeId)!, reportedVolumeUsd};
    const result = available(trade, gap);
    await route.fulfill({json: {...result, analysis: {...result.analysis, baseMint: trade.tokenOut.mint, quoteMint: trade.tokenIn.mint}}});
  });
  await page.goto('/');
  await page.getByLabel(/wallet address/i).fill(SYNTHETIC_WALLETS.active);
  await page.getByRole('button', {name: 'Analyze wallet'}).click();
  const panel = page.getByRole('region', {name: 'Recent trade review'});
  await panel.getByRole('button', {name: 'Review up to 5 recent pool trades'}).click();
  await expect(panel.getByRole('status').first()).toHaveText('Review complete. 5 of 5 settled.');
  const ranked = panel.getByRole('list', {name: 'Ranked comparisons'}).getByRole('listitem');
  await expect(ranked).toHaveCount(3);
  const expected = [
    [ids.sellBetter, 'Approx. $2.42'],
    [ids.sellWorse, null],
    [ids.unsupportedPair, 'Approx. $0.01'],
  ] as const;
  for (const [index, [id, usd]] of expected.entries()) {
    const row = ranked.nth(index);
    await expect(row.getByText(/Matched .+ prior close|below|above/i)).toBeVisible();
    await expect(row.getByText(/\bbps\b/i)).toHaveCount(0);
    if (usd) await expect(row.getByText(usd, {exact: false})).toBeVisible();
    else await expect(row.getByText(/Approx\./)).toHaveCount(0);
    await expect(row.getByRole('link', {name: /Solana Explorer/})).toHaveAttribute('href', `https://explorer.solana.com/tx/${rows.get(id)!.signature}`);
  }
  const sample = panel.getByRole('list', {name: 'Sample outcomes'});
  await expect(sample.getByText(/\bbps\b/i)).toHaveCount(0);
  const neutralRow = sample.getByRole('listitem').filter({
    has: page.locator(`a[href$="/${rows.get(ids.noPool)!.signature}"]`),
  });
  await expect(neutralRow).toHaveCount(1);
  await expect(neutralRow.getByText(/approx|\$/i)).toHaveCount(0);
  const sampled = sample.getByRole('listitem');
  await expect(sampled).toHaveCount(5);
  for (const [index, trade] of [...rows.values()].slice(0, 5).entries()) {
    await expect(sampled.nth(index).getByRole('link', {name: /Solana Explorer/})).toHaveAttribute('href', `https://explorer.solana.com/tx/${trade.signature}`);
  }
  const attribution = panel.getByRole('link', {name: 'Powered by CoinGecko API'});
  await expect(attribution).toBeVisible();
  await expect(attribution).toHaveAttribute('href', 'https://www.coingecko.com/en/api/');
});

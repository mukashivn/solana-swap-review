import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { base, pools, quote } from '../../../../services/worker/test/fixtures/runtimeDirection';

const AUDIT_RAW_WALLET = '5'.repeat(44);
const AUDIT_RAW_SIGNATURE = '7'.repeat(88);
const AUDIT_RAW_FIELD = 'audit-raw-swap-payload-marker';

const SENTINEL = 'test-sentinel-key-phase4-do-not-use';
const BANNED_REQUEST_PATTERNS = [/x-cg-pro-api-key/i, /COINGECKO/i, /pro-api\.coingecko\.com/i];

function listFiles(dir: string): string[] {
  const entries = readdirSync(dir);
  const files: string[] = [];
  for (const name of entries) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) files.push(...listFiles(full));
    else files.push(full);
  }
  return files;
}

test('network audit verifies strict same-origin requests and zero key/provider leakage across Compare Pools, Wallet, and Trade Detail', async ({
  page,
  request,
  baseURL,
}) => {
  const origin = new URL(baseURL!).origin;
  const port = Number(new URL(baseURL!).port || 8791);
  const assetsDir = resolve(process.cwd(), '../..', `.wrangler/e2e-${port}/assets`);

  // 1. Sentinel must not appear in any served build asset
  const assetFiles = listFiles(assetsDir);
  expect(assetFiles.length).toBeGreaterThan(0);
  for (const file of assetFiles) {
    const content = readFileSync(file, 'utf8');
    expect(content, `Sentinel found in asset ${file}`).not.toContain(SENTINEL);
  }

  // Reset per-run upstream stub counters and discover synthetic active wallet
  const resetRes = await request.post('/__audit/reset');
  expect(resetRes.ok()).toBe(true);
  const initStats = await (await request.get('/__audit/stats')).json();
  const activeWallet = initStats.activeWallet as string;

  const violations: string[] = [];
  const apiResponses: Array<{ url: string; body: string; headers: Record<string, string> }> = [];

  page.on('request', (req) => {
    const reqUrl = new URL(req.url());
    if (reqUrl.origin !== origin) {
      violations.push(`Non-same-origin request: ${req.url()}`);
    }
    if (reqUrl.pathname.startsWith('/api/') && !reqUrl.pathname.startsWith('/api/v1/')) {
      violations.push(`Unexpected API path: ${reqUrl.pathname}`);
    }
    const reqHeaders = JSON.stringify(req.headers());
    const reqBody = req.postData() ?? '';
    for (const target of [req.url(), reqHeaders, reqBody]) {
      if (target.includes(SENTINEL)) violations.push(`Sentinel in browser request: ${req.url()}`);
      for (const pattern of BANNED_REQUEST_PATTERNS) {
        if (pattern.test(target)) {
          violations.push(`Banned token (${pattern}) in browser request to ${req.url()}`);
        }
      }
    }
  });

  page.on('response', async (res) => {
    const resUrl = new URL(res.url());
    if (resUrl.origin === origin && resUrl.pathname.startsWith('/api/v1/')) {
      const headers = res.headers();
      const body = await res.text().catch(() => '');
      apiResponses.push({ url: res.url(), body, headers });
      if (JSON.stringify(headers).includes(SENTINEL) || body.includes(SENTINEL)) {
        violations.push(`Sentinel leaked in API response from ${res.url()}`);
      }
    }
  });

  // 2. Compare Pools flow (SOL -> USDC)
  await page.goto('/?tab=compare');
  await page.getByRole('group', { name: 'Sell' }).getByRole('option', { name: 'SOL', exact: true }).click();
  await page.getByRole('group', { name: 'Buy' }).getByRole('option', { name: 'USDC', exact: true }).click();
  await page.getByRole('button', { name: 'Compare pools' }).click();
  await expect(page.getByRole('heading', { name: /Orca led in 12 of 12 comparable minutes/i })).toBeVisible();
  // Exact pair-route upstream caps: two discovery searches (one per token side), at most three minute series.
  const compareStats = await (await request.get('/__audit/stats')).json();
  expect(compareStats.discoverySearches).toBe(2);
  expect(compareStats.ohlcvRequests).toBeGreaterThan(0);
  expect(compareStats.ohlcvRequests).toBeLessThanOrEqual(3);
  expect(compareStats.metadataWithSentinel).toBe(0);

  // 3. Review Wallet + Trade Detail v2 flow
  await page.getByRole('tab', { name: 'Review Wallet' }).click();
  await page.getByLabel(/public.*(?:wallet|address)|wallet address/i).fill(activeWallet);
  await page.getByRole('button', { name: 'Analyze wallet' }).click();
  const firstTrade = page.getByRole('listbox').getByRole('option').first();
  await expect(firstTrade).toBeVisible();
  await firstTrade.click();
  await expect(page.getByText(/prior close|other pools/i).first()).toBeVisible();

  expect(violations, violations.join('\n')).toEqual([]);
  expect(apiResponses.length).toBeGreaterThanOrEqual(4);

  // 4. Verify real CoinGecko adapter hit audited stub with sentinel on ALL THREE flows
  const finalStats = await (await request.get('/__audit/stats')).json();
  expect(finalStats.outboundBypassAttempted).toBe(0);
  expect(finalStats.totalWithSentinel).toBeGreaterThanOrEqual(4);
  expect(finalStats.comparePoolsWithSentinel).toBeGreaterThan(0);
  expect(finalStats.walletWithSentinel).toBeGreaterThan(0);
  expect(finalStats.tradeDetailWithSentinel).toBeGreaterThan(0);
  // Token labels: at most one batch of at most 30 mints, keyed by the server, never by the browser.
  expect(finalStats.metadataWithSentinel).toBe(1);
  expect(finalStats.metadataMaxMints).toBeGreaterThan(0);
  expect(finalStats.metadataMaxMints).toBeLessThanOrEqual(30);
  const metadataCalls = apiResponses.filter((r) => new URL(r.url).pathname === '/api/v1/token-metadata');
  expect(metadataCalls.length).toBe(1);
});

test('metadata rate limit leaves the rendered trade inspectable and a new analysis still respects the shared quota', async ({
  page,
  request,
}) => {
  await request.post('/__audit/reset');
  const activeWallet = (await (await request.get('/__audit/stats')).json()).activeWallet as string;
  // First request (wallet trades) passes, the next one (the background metadata lookup) is refused.
  await request.post('/__audit/quota', { data: { allow: 1, deny: 1 } });

  const metadataStatus = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/v1/token-metadata');
  await page.goto('/');
  await page.getByRole('tab', { name: 'Review Wallet' }).click();
  await page.getByLabel(/public.*(?:wallet|address)|wallet address/i).fill(activeWallet);
  await page.getByRole('button', { name: 'Analyze wallet' }).click();
  expect((await metadataStatus).status()).toBe(429);

  // The rendered trade list stays usable and the metadata failure is silent.
  const firstTrade = page.getByRole('listbox').getByRole('option').first();
  await expect(firstTrade).toBeVisible();
  await firstTrade.click();
  await expect(page.getByText(/prior close|other pools/i).first()).toBeVisible();
  const afterRateLimit = await (await request.get('/__audit/stats')).json();
  expect(afterRateLimit.metadataWithSentinel).toBe(0);

  // The shared per-IP quota still applies to a new analysis request.
  await request.post('/__audit/quota', { data: { allow: 0, deny: 1 } });
  await page.getByRole('button', { name: /Review up to \d+ recent pool trades/ }).click();
  await expect(page.getByText(/rate limit reached/i).first()).toBeVisible();
  expect((await (await request.get('/__audit/stats')).json()).outboundBypassAttempted).toBe(0);
});

test('runtime direction stays bounded and private on cold, retained-warm, expired-negative and throttled comparisons', async ({ request }) => {
  const health = await request.get('/api/v1/health');
  expect(await health.json()).toMatchObject({ features: { runtimePoolDirection: true } });
  const reset = async () => {
    expect((await request.post('/__audit/reset', { data: { runtime: true } })).ok()).toBe(true);
  };
  const stats = async () => (await request.get('/__audit/stats')).json();
  const compare = async (status = 200) => {
    const response = await request.post('/api/v1/pair-pool-comparison', {
      data: { sellMint: base, buyMint: quote, windowMinutes: 15 },
    });
    expect(response.status()).toBe(status);
    expect(response.headers()['cache-control']).toBe('no-store');
    const text = await response.text();
    for (const value of [SENTINEL, AUDIT_RAW_WALLET, AUDIT_RAW_SIGNATURE, AUDIT_RAW_FIELD]) {
      expect(text).not.toContain(value);
    }
    expect(text).not.toMatch(/"(?:tx_hash|tx_from_address|from_token_amount|to_token_amount|ohlcv_list)"/);
    return JSON.parse(text);
  };
  const checkReads = async (discoverySearches: number, ohlcvRequests: number, runtimeTradeReads: number, calls: number[]) => {
    const audit = await stats();
    expect(audit).toMatchObject({ discoverySearches, ohlcvRequests, runtimeTradeReads, outboundBypassAttempted: 0 });
    expect(audit.totalWithSentinel).toBe(discoverySearches + ohlcvRequests + runtimeTradeReads);
    expect(audit.runtimeLogs).toHaveLength(calls.length);
    for (const [index, entry] of audit.runtimeLogs.entries()) {
      expect(entry).toEqual({
        requestId: expect.any(String), route: 'pair-pool-comparison', statusClass: calls[index] === 0 ? 4 : 2,
        durationMs: expect.any(Number), upstreamCalls: calls[index], cacheHit: expect.any(Boolean),
        ...(calls[index] === 0 ? {} : { analysisOutcome: 'available' }),
      });
    }
    const log = JSON.stringify(audit.runtimeLogs);
    for (const value of [base, quote, ...pools, AUDIT_RAW_WALLET, AUDIT_RAW_SIGNATURE, AUDIT_RAW_FIELD, SENTINEL]) {
      expect(log).not.toContain(value);
    }
  };
  const expectTwoVerified = (result: { pools: { poolAddress: string; directionSource: string }[] }) => {
    expect(new Map(result.pools.map(({ poolAddress, directionSource }) => [poolAddress, directionSource]))).toEqual(
      new Map([[pools[0], 'recent_swaps'], [pools[1], 'recent_swaps']]),
    );
  };

  await reset();
  const { upstreamCalls: coldCalls, ...cold } = await compare();
  expect(coldCalls).toBe(8);
  expectTwoVerified(cold);
  expect(cold.notCompared).toEqual([expect.objectContaining({ poolAddress: pools[2], reason: 'NO_RECENT_SWAPS' })]);
  await checkReads(2, 3, 3, [8]);

  const { upstreamCalls: warmCalls, ...warm } = await compare();
  expect(warmCalls).toBe(4);
  expect(warm).toEqual(cold);
  await checkReads(4, 5, 3, [8, 4]);

  expect((await request.post('/__audit/runtime', { data: { advanceMs: 10 * 60_000 } })).ok()).toBe(true);
  const expired = await compare();
  expectTwoVerified(expired);
  expect(expired.notCompared).toEqual(cold.notCompared);
  await checkReads(6, 8, 4, [8, 4, 6]);

  expect((await request.post('/__audit/runtime', { data: { advanceMs: 10 * 60_000, throttleNext: true } })).ok()).toBe(true);
  const throttled = await compare();
  expectTwoVerified(throttled);
  expect(throttled.notCompared).toEqual([expect.objectContaining({ poolAddress: pools[2], reason: 'CHECK_SKIPPED' })]);
  await checkReads(8, 11, 5, [8, 4, 6, 6]);

  expect((await request.post('/__audit/runtime', { data: { advanceMs: 89_000 } })).ok()).toBe(true);
  const coolingDown = await compare();
  expectTwoVerified(coolingDown);
  expect(coolingDown.notCompared).toEqual([expect.objectContaining({ poolAddress: pools[2], reason: 'CHECK_SKIPPED' })]);
  await checkReads(10, 14, 5, [8, 4, 6, 6, 5]);

  expect((await request.post('/__audit/runtime', { data: { advanceMs: 1_000 } })).ok()).toBe(true);
  const recovered = await compare();
  expectTwoVerified(recovered);
  expect(recovered.notCompared).toEqual(cold.notCompared);
  await checkReads(12, 17, 6, [8, 4, 6, 6, 5, 6]);

  expect((await request.post('/__audit/quota', { data: { allow: 0, deny: 1 } })).ok()).toBe(true);
  expect(await compare(429)).toMatchObject({ error: { code: 'RATE_LIMITED' } });
  await checkReads(12, 17, 6, [8, 4, 6, 6, 5, 6, 0]);
});

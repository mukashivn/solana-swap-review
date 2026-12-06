import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { SYNTHETIC_WALLETS } from '../../../../services/worker/test/fixtures/syntheticProvider';

const SOL = 'So11111111111111111111111111111111111111112';
const UNKNOWN = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';

test('keyboard tabs, per-tab state preservation, URL prefill with zero auto-submit, and mobile back scroll', async ({ page }) => {
  let pairRequests = 0;
  page.on('request', (req) => {
    if (req.url().includes('/api/v1/pair-pool-comparison')) pairRequests += 1;
  });

  // Direct URL reload with symbol-less token prefills Compare without auto-submitting
  await page.goto(`/?tab=compare&sellMint=${SOL}&buyMint=${UNKNOWN}`);
  await expect(page.getByRole('tab', { name: 'Compare Pools' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText(`Unknown token · ${UNKNOWN.slice(0, 4)}...${UNKNOWN.slice(-4)}`)).toBeVisible();
  expect(pairRequests).toBe(0);

  // Keyboard switching back to Review Wallet preserves Compare state
  const compareTab = page.getByRole('tab', { name: 'Compare Pools' });
  await compareTab.focus();
  await compareTab.press('ArrowLeft');
  const walletTab = page.getByRole('tab', { name: 'Review Wallet' });
  await expect(walletTab).toBeFocused();
  await expect(walletTab).toHaveAttribute('aria-selected', 'true');

  // Switch back to Compare tab: symbol-less pair is still preserved
  await walletTab.press('ArrowRight');
  await expect(page.getByText(`Unknown token · ${UNKNOWN.slice(0, 4)}...${UNKNOWN.slice(-4)}`)).toBeVisible();

  // Invalid URL mint drops invalid side and shows hint, never auto-submits
  await page.goto(`/?tab=compare&sellMint=invalid-mint&buyMint=${SOL}`);
  await expect(page.getByText('Ignored invalid token mint in URL.')).toBeVisible();
  expect(pairRequests).toBe(0);

  // Mobile back restores selected row and list scroll position
  const isMobile = (page.viewportSize()?.width ?? 1440) < 1024;
  if (isMobile) {
    await page.goto('/');
    await page.getByLabel(/wallet address/i).fill(SYNTHETIC_WALLETS.capped);
    await page.getByRole('button', { name: 'Analyze wallet' }).click();
    const lastOption = page.getByRole('listbox').getByRole('option').nth(15);
    await lastOption.scrollIntoViewIfNeeded();
    const scrollBefore = await page.evaluate(() => window.scrollY);
    expect(scrollBefore).toBeGreaterThan(0);
    await lastOption.click();
    await expect(page.getByRole('heading', { name: 'Trade Detail' })).toBeVisible();
    await page.getByRole('button', { name: 'Back to trades' }).click();
    await expect(lastOption).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(scrollBefore);
  }

  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

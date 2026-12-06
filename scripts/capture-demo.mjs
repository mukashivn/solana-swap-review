// Records the demo video and README screenshots from the live site.
// Read-only: pastes the example wallet, clicks, and reads. Usage: node scripts/capture-demo.mjs [baseUrl]
import { chromium } from '@playwright/test';
import { mkdirSync, renameSync } from 'node:fs';

const base = process.argv[2] ?? 'https://solana-swap-review.bee-dev.workers.dev';
const shots = 'docs/media';
const videoDir = 'demo-video';
mkdirSync(shots, { recursive: true });
mkdirSync(videoDir, { recursive: true });

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  recordVideo: { dir: videoDir, size: { width: 1440, height: 900 } },
});
const page = await context.newPage();

async function caption(text) {
  await page.evaluate((t) => {
    let el = document.getElementById('demo-caption');
    if (!el) {
      el = document.createElement('div');
      el.id = 'demo-caption';
      el.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:99999;max-width:1100px;'
        + 'padding:14px 22px;border-radius:12px;background:rgba(10,12,20,.92);color:#fff;font:600 22px/1.35 system-ui,sans-serif;'
        + 'text-align:center;border:1px solid rgba(255,255,255,.25);pointer-events:none';
      document.body.appendChild(el);
    }
    el.textContent = t;
    el.style.display = t ? 'block' : 'none';
  }, text);
}
const pause = (ms) => page.waitForTimeout(ms);
const bodyText = async () => (await page.locator('body').innerText());

// 1. Home
await page.goto(base);
await pause(800);
await caption('Solana Swap Review: paste any public Solana wallet. Read-only, no wallet connect, no signing.');
await pause(4500);
await page.screenshot({ path: `${shots}/00-home.png` });

// 2. Wallet trades
await caption('');
await page.getByRole('button', { name: 'Try example wallet' }).click();
await page.getByRole('listbox').waitFor({ timeout: 30_000 });
await pause(1200);
await caption('Up to 30 recent pool trades from the last 7 days, read from CoinGecko onchain data.');
await pause(4500);
await page.screenshot({ path: `${shots}/01-wallet-trades.png` });

// 3. Trade Detail (available benchmark)
const rows = page.getByRole('listbox').getByRole('option');
await rows.nth(0).click();
await page.getByRole('heading', { name: 'Trade Detail' }).waitFor({ timeout: 30_000 });
await page.getByText('Estimated vs prior pool close').first().waitFor({ timeout: 30_000 }).catch(() => {});
await pause(1200);
await caption('Each fill is compared with the same pool\'s prior 1-minute close. The gap is in basis points.');
await pause(5500);
await page.screenshot({ path: `${shots}/02-trade-detail.png` });
await page.getByText('On-chain evidence').first().scrollIntoViewIfNeeded();
await caption('Proof: signature, pool and token mints, with a link to Solana Explorer.');
await pause(4500);
await page.getByText('Estimated vs prior pool close').first().scrollIntoViewIfNeeded();

// 4. Look for a trade whose reference price is unavailable (at most 6 more rows)
let foundUnavailable = false;
for (let i = 1; i <= 6 && !foundUnavailable; i++) {
  await rows.nth(i).click();
  await pause(3500);
  if (/Reference price unavailable/.test(await bodyText())) {
    foundUnavailable = true;
    await caption('When no valid prior candle exists, the app says so. It never invents a 0.0 bps gap.');
    await pause(5000);
    await page.screenshot({ path: `${shots}/03-unavailable.png` });
  }
}
console.log('unavailable case found:', foundUnavailable);

// 5. Compare Pools from a trade
await rows.nth(0).click();
await page.getByRole('button', { name: 'Compare this pair over time' }).waitFor({ timeout: 30_000 });
await caption('');
await page.getByRole('button', { name: 'Compare this pair over time' }).click();
await page.getByRole('tab', { name: 'Compare Pools' }).waitFor();
await pause(1500);
await caption('Compare Pools: the same exact pair across up to 3 pools. Pools may be checked against recent swaps.');
await pause(5000);
await caption('');
await page.getByRole('button', { name: 'Compare pools' }).click();
await page.waitForFunction(
  () => /How often each pool led|Latest close of the only usable pool|Not compared|No matching|unavailable|Direction checked/i.test(document.body.innerText),
  null, { timeout: 30_000 },
).catch(() => console.log('compare result wait timed out'));
await pause(1500);
await caption('Pools are ranked only when price direction is verified from their own recent swaps.');
await pause(6000);
await page.screenshot({ path: `${shots}/04-compare-pools.png` });
await page.mouse.wheel(0, 700);
await caption('Every pool left out is listed with a plain reason. Nothing is silently dropped.');
await pause(5500);
await page.screenshot({ path: `${shots}/05-compare-reasons.png` });

// 6. Close
await caption('Data: CoinGecko onchain API. Powered by CoinGecko API.');
await pause(4000);
await caption('');
await context.close();
const video = await page.video().path();
renameSync(video, `${videoDir}/solana-swap-review-demo.webm`);
await browser.close();
console.log('video:', `${videoDir}/solana-swap-review-demo.webm`);

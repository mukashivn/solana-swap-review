import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.PLAYWRIGHT_WORKER_PORT ?? 8788);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid PLAYWRIGHT_WORKER_PORT');
const comparisonMode = process.env.PLAYWRIGHT_POOL_COMPARISON_MODE ?? 'on';
if (comparisonMode !== 'on' && comparisonMode !== 'off') throw new Error('Invalid PLAYWRIGHT_POOL_COMPARISON_MODE');
const origin = `http://127.0.0.1:${port}`;
const assetsDir = `.wrangler/e2e-${port}/assets`;

export default defineConfig({
  testDir: './tests/e2e',
  testIgnore: /network-audit\.spec\.ts/,
  outputDir: `./test-results/${comparisonMode}-${port}`,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: { baseURL: origin, trace: 'retain-on-failure',
    ...(process.env.PLAYWRIGHT_USE_SYSTEM_CHROME === '1' ? { channel: 'chrome' } : {}),
  },
  projects: [
    { name: 'mobile-360', use: { ...devices['Desktop Chrome'], viewport: { width: 360, height: 800 } } },
    { name: 'mobile-390', use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 } } },
    { name: 'desktop-1440', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } } },
  ],
  webServer: {
    command: `npm run build -w apps/web -- --outDir ../../${assetsDir} --emptyOutDir && npx wrangler dev --config services/worker/wrangler.e2e.jsonc --env-file /dev/null --assets ${assetsDir} --persist-to .wrangler/e2e-${port}/state --var POOL_COMPARISON_ENABLED:${comparisonMode === 'on'} --ip 127.0.0.1 --port ${port}`,
    cwd: '../..',
    url: `${origin}/api/v1/health`,
    timeout: 90_000,
    reuseExistingServer: false,
    env: { WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false' },
  },
});

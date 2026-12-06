import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.PLAYWRIGHT_AUDIT_PORT ?? 8791);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid PLAYWRIGHT_AUDIT_PORT');
const origin = `http://127.0.0.1:${port}`;
const assetsDir = `.wrangler/e2e-${port}/assets`;
const sentinel = 'test-sentinel-key-phase4-do-not-use';

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: /network-audit\.spec\.ts/,
  outputDir: `./test-results/audit-${port}`,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: origin,
    trace: 'retain-on-failure',
    ...(process.env.PLAYWRIGHT_USE_SYSTEM_CHROME === '1' ? { channel: 'chrome' } : {}),
  },
  projects: [
    { name: 'audit-desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } } },
  ],
  webServer: {
    command: `npm run build -w apps/web -- --outDir ../../${assetsDir} --emptyOutDir && npx wrangler dev --config services/worker/wrangler.audit.jsonc --env-file /dev/null --assets ${assetsDir} --persist-to .wrangler/e2e-${port}/state --var COINGECKO_API_KEY:${sentinel} --ip 127.0.0.1 --port ${port}`,
    cwd: '../..',
    url: `${origin}/api/v1/health`,
    timeout: 90_000,
    reuseExistingServer: false,
    env: { WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false' },
  },
});

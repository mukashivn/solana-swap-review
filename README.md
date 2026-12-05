# Solana Swap Review

Read-only post-trade review for public Solana mainnet wallet addresses. Review up to 30 recent provider-indexed pool trades in the trailing seven days, then inspect one row at a time against the prior close of its pool. No wallet connection, signing, private keys, PnL, or trading recommendations.

**Live demo:** https://solana-swap-review.bee-dev.workers.dev

## Local setup

Use Node.js **22.22.2** LTS and npm **10.9.7**. Run from repository root:

```bash
npm ci
npm run contract:check
npm run typecheck
npm test
npm run build
npx playwright install chromium
PLAYWRIGHT_POOL_COMPARISON_MODE=on npm run test:e2e
PLAYWRIGHT_POOL_COMPARISON_MODE=off npm run test:e2e
```

`npm run scan:secrets` checks tracked and unignored files for CoinGecko keys or committed `.dev.vars`/`.env` files (CI runs it too). If `docs/openapi.yaml` changes, run `npm run contract:generate` and include the generated types. Tests use synthetic fixtures only; no API key needed. `npm run preview:worker` serves the compiled SPA and API on one origin. For two-port development, run `npm run dev:worker` and `npm run dev:web` in separate terminals after the first build. Vite proxies `/api` to the Worker.

For optional live local review, copy `services/worker/.dev.vars.example` to `services/worker/.dev.vars` and add your CoinGecko Analyst key there. Copy `apps/web/.env.example` to `apps/web/.env.local` to configure an optional verified public example wallet. Local files are ignored. Never put credentials in `VITE_*`; those values are public in built assets. Both example files are templates, not deployment inputs.

Before release, configure `VITE_EXAMPLE_WALLET_ADDRESS` only with a vetted public address. Verify in live preview that the displayed trades span more than ten minutes and at least one trade has an available prior-close comparison. If the address fails either check, replace it or leave the example unset.

## Same-pair pool comparison (Phase 3)

`POOL_COMPARISON_ENABLED` defaults to `"false"` in the Worker. When off, health omits the feature and comparison requests return 404 without calling CoinGecko. For authorized local or preview verification only, explicitly set `POOL_COMPARISON_ENABLED="true"` in the Worker environment. Live access still requires separate server-side configuration. Playwright tests both flag settings with synthetic data only.

The action compares one trade with the actual pool's prior close and one same-pair peer close for the same minute. It checks up to two eligible peers in current provider order. Results are historical evidence in bps, not executable prices or venue advice.

Do not enable this publicly or merge into the submission branch until Phase 1 Gate G2, Phase 3 live go/no-go, and Gate G2+ pass.

## CoinGecko integration

The Worker uses CoinGecko Pro wallet trades and pool OHLCV. A wallet lookup reads at most two 50-row pages and displays at most 30 results. It is not complete transaction history. Caps, skipped rows, and partial search are explicit. A failed lookup is not an empty wallet. [Powered by CoinGecko API](https://www.coingecko.com/en/api/).

Upstream requests never follow redirects. The plan specified `redirect: "error"`, but the Workers runtime (workerd) rejects that value, so the client sends `redirect: "manual"` and treats every `3xx` or opaque-redirect response as `UPSTREAM_UNAVAILABLE` (covered by Worker tests).

The trade list shows when it was retrieved ("Updated … ago") next to a **Refresh trades** button. Each Worker isolate caches a normalized wallet list for 30 seconds to protect provider quota, so refreshing within that window can return the same list and the same retrieval time. Very active wallets can push a listed trade out of the 30-row window quickly; inspecting it then shows "Trade no longer available" with a refresh action, because the Worker never trusts trade data sent by the browser.

The system benchmarks one provider-indexed pool-trade row, not the net fill of its entire transaction. For base mint `B` and quote mint `Q` (verified by address), executed price `E` is the ratio of native quote amount to native base amount. Reference price `R` is the latest positive-volume, positive-close one-minute candle from the same pool that closed at or before the trade and was at most 300 seconds old. For a base buy, gap is `(E / R − 1) × 10,000` bps; for a base sell, gap is `(1 − E / R) × 10,000` bps. Positive means worse than reference; negative means better. The benchmark is a historical proxy, not an executable quote, and does not isolate fees or other effects. When reference data is unavailable, the UI preserves trade evidence and shows why it cannot calculate a gap.

## Solana integration

Input is a public 32-byte Base58 address. Transactions link to [Solana Explorer](https://explorer.solana.com/); detail preserves transaction signature, pool identifier when present, and original token mints. A transaction may include multiple distinct indexed pool-trade rows, each inspectable separately.

## Owner release checklist

1. Verify live source feasibility with `npm run verify:g0 -- --wallet <active-public-address> --inactive <inactive-public-address>`. Candle orientation was independently confirmed for Gate G0 (see [`docs/g0-verification.md`](docs/g0-verification.md)): with `currency=token&token=base`, the close is quote per base. `COINGECKO_ORIENTATION_VERIFIED` is therefore `"true"` by default in `services/worker/wrangler.jsonc`. Each trade must still match the candle's base/quote metadata, and stale or missing candles remain unavailable. Set it to `"false"` to disable benchmarks if a future check finds a mismatch; the Worker then preserves trade evidence without computing a reference. Do not publish keys, raw payloads, or wallet lookup logs.
2. Configure the Cloudflare production secret from `services/worker`: `npx wrangler secret put COINGECKO_API_KEY --env production`.
3. From repository root, run `npm run deploy` (runs contract check, typecheck, secret scan, `npm run build`, bundle isolation check, and `npm run deploy:worker`). Pass `-- --sync-secret` if `COINGECKO_API_KEY` in `services/worker/.dev.vars` needs to be re-uploaded to Cloudflare. Deployment uses the explicit `production` environment (`LIVE_ANALYSIS_ENABLED="true"`, `POOL_COMPARISON_ENABLED="true"`); turn off the flags and redeploy if live review or comparison must be disabled.
4. Cross-check three real rows in Explorer, one available benchmark by hand, and one unavailable benchmark. Verify responsive/keyboard access, attribution, `/api/*` JSON routing, rate limits and Workers Free CPU use. Update the live demo link only after verification.

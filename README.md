# Solana Swap Review

Read-only review of long-tail Solana swaps. Paste any public wallet address, see its recent pool trades, and check each trade against historical pool prices. A second tool, **Compare Pools**, shows which pool of a token pair had the better price over the last 15 or 60 minutes.

No wallet connection, no signing, no private keys, no PnL, no trading advice. Every number is a historical, provider-indexed observation, never an executable quote.

**Live demo:** https://solana-swap-review.bee-dev.workers.dev  
**Demo video (about 1 minute):** https://youtu.be/IRz7plv6psw

Built for the Long Tail hackathon, Trading & Financial Markets track (CoinGecko data). All work in this repository, including the full git history, was done from 1 December 2026 onward.

## Who it is for

**User:** a retail trader who swaps long-tail tokens on Solana pools, where liquidity is thin and prices move between pools.

**Problem:** after a swap, there is no quick way to tell whether the fill was fair, or whether another pool of the same pair was giving a better price at that minute. Explorers show the transaction, not how it compares.

**What this does:** paste a public address and get, for each recent pool trade, the gap in basis points versus the same pool's prior one-minute close. Then compare up to three pools of the same pair. Use it next week to check a trade you just made, or to pick a pool before the next one. It never gives advice and never touches a wallet.

## Screenshots

![Walkthrough: wallet trades, Trade Detail, Compare Pools](docs/media/demo.gif)

| Wallet trades | Trade Detail: gap vs prior close |
|---|---|
| ![Recent pool trades for a public wallet](docs/media/01-wallet-trades.png) | ![Executed price vs prior pool close, with Explorer proof](docs/media/02-trade-detail.png) |

| Reference unavailable (shown honestly) | Compare Pools: ranked pools |
|---|---|
| ![No valid prior candle, so no gap is shown](docs/media/03-unavailable.png) | ![Pools ranked, direction checked from recent swaps](docs/media/04-compare-pools.png) |

Pools left out of a ranking are listed with a reason:

![Pools not compared, each with a plain reason](docs/media/05-compare-reasons.png)

## What a judge can try

### 3-minute tour

No setup needed, use the live demo.

1. Open the demo. On **Review Wallet**, paste `8StkTM9BXnsWwWcbihCL8pUn9xBePvjQfXHqTkNjuyGD` (a very active public wallet, so it nearly always has trades). Up to 30 recent pool trades appear.
2. Select a trade. **Trade Detail** shows the executed price, the prior one-minute close of the same pool, the gap in bps, and a Solana Explorer link as proof.
3. Try a few rows. Some show **reference unavailable** with a reason, instead of a made-up number.
4. Open **Compare Pools**, or jump in from a trade. Pick a pair and a 15 or 60 minute window. Pools are ranked, and pools left out are listed with a reason.

If the example wallet has no trades in the last seven days, use any active public Solana address.

| Flow | What you do | What you see |
|---|---|---|
| **Review Wallet** | Paste a public Solana address (32-byte Base58). | Up to 30 recent pool trades from the trailing seven days, grouped by transaction, with token names, USD volume reported by the provider and a link to Solana Explorer. |
| **Trade Detail** | Select one trade. | Executed price vs the prior one-minute close of the same pool, as a gap in basis points. Positive means worse than the reference, negative means better. If no reference exists, the UI says why. |
| **Same-pair comparison** | Open Trade Detail for an eligible trade. | The executed pool compared with up to three alternative pools for the same pair at the same minute. Ties and failed alternatives are reported. |
| **Compare Pools** | Choose a sell token, a buy token and a 15 or 60 minute window (or jump in from a reviewed trade). | Up to three pools for that exact pair, ranked by how often each led and by the price gap at the latest shared minute. Pools that cannot be trusted are listed with a plain reason, never silently dropped. |

Honesty rules the UI follows:

- A failed lookup is never shown as an empty wallet or "no pools".
- Caps are explicit: 30 trades shown, 3 pools compared, partial results labelled.
- A pool is ranked only when its price direction is verified. Unverified pools are disclosed with a reason such as "Swaps disagree with price history" or "Price too close to 1:1".
- Each ranked pool shows where its direction came from: **recorded evidence** (a hand-verified pair registry) or **Direction checked from recent swaps** (runtime check, below).

## How it uses CoinGecko (onchain Pro API)

The browser never talks to CoinGecko. A Cloudflare Worker holds the API key as a secret and exposes a small same-origin API (`/api/v1/*`, contract in [`docs/openapi.yaml`](docs/openapi.yaml)). Base URL: `https://pro-api.coingecko.com/api/v3/onchain/networks/solana`, header `x-cg-pro-api-key`.

| Endpoint | Used for | Bounds |
|---|---|---|
| `GET /wallets/{address}/trades` | Review Wallet list and trade lookup. | Up to 2 pages of 50 rows, `include_anomalous=false`, at most 30 trades shown. Cached per isolate for 30 s. |
| `GET /pools/{pool}/ohlcv/minute` | Prior-close benchmark, same-pair comparison, Compare Pools history. | `currency=token`, `token=base`, 1-minute candles, closed minutes only. |
| `GET /tokens/{mint}/pools` | Pool discovery for a pair (one page per token side). | 2 calls per Compare Pools request. |
| `GET /tokens/multi/{mints}` | Display-only token names. Labels never affect matching or analysis. | One batch of at most 30 mints. |
| `GET /pools/{pool}/trades` | Runtime direction check (feature 006). | `per_page=20`, at most 3 per comparison. |

Safeguards on every upstream call:

- 3 second timeout, no retries, redirects never followed (any `3xx` is treated as unavailable).
- Hard ceilings per request: wallet review reads at most 2 pages; same-pair comparison at most 7 calls; Compare Pools at most 8 calls (2 discovery + 3 OHLCV + 3 trades), concurrency 2, 10 second overall deadline.
- Per-client rate limit of 20 requests per 60 seconds, responses are `no-store`.
- Any provider `429` is passed on as a temporary error with `Retry-After`.
- The Worker never trusts prices, pool addresses or timestamps sent by the browser. It re-resolves the trade from the wallet list.

### Runtime pool direction check (feature 006)

The hard part of ranking long-tail pools is knowing which way a pool quotes its price. A reciprocal price would rank a pool upside down. A hand-verified registry covers only SOL/USDC, so for other pairs the Worker checks direction itself:

1. Read the pool's last 20 swaps and its closed one-minute candles.
2. For each swap that falls in a closed minute, compute quote-per-base from exact token amounts.
3. Accept the pool only if every matched swap lies inside that minute's low-high range (widened 0.5%) in the stated direction and none fits the reciprocal. The reciprocal is never auto-inverted.
4. Pairs priced near 1:1 (between 0.5 and 2) cannot be told apart from their reciprocal, so no trades are spent and the pool is disclosed.

Quota protection: verdicts are cached per pool (24 h verified, 10 min unverified, 500 entries max, verdict only, never swap data); at most 30 trade reads per rolling minute per Worker isolate; a `429` anywhere in a comparison stops new trade reads for at least 60 seconds. Wallet addresses and transaction signatures in trade data are discarded when parsed and never cached or logged.

The check is controlled by `RUNTIME_DIRECTION_ENABLED` (`"true"` in the production environment, `"false"` in the base config). With it off, behaviour equals the registry-only Compare Pools.

## How it uses Solana

Solana is the subject of the product, not decoration. The app reviews onchain swaps made by Solana accounts in Solana DEX pools.

- **Input is a Solana account:** a public, 32-byte Base58 address, validated before any call. Nothing else: no keys, no wallet adapter, no signing.
- **Onchain swaps as data:** each row is a pool swap that happened onchain, with its transaction signature, pool address and token mints kept as evidence.
- **Identity by mint:** tokens are matched by Solana mint address, never by symbol, because long-tail symbols collide. Pool metadata must report the same base and quote mints as the trade, or the benchmark is refused.
- **Native amounts:** prices come from exact on-chain token amounts and decimals, using exact decimal math.
- **Verifiable:** signatures link to [Solana Explorer](https://explorer.solana.com/). One transaction may hold several pool-trade rows, each inspectable separately.
- **Multi-DEX:** Compare Pools works across Solana pools from different DEXes (for example Orca and PancakeSwap V3 Solana), as reported by the provider.
- **Wrapped SOL:** SOL appears as the wrapped SOL mint `So111...112`.

Scope, stated plainly: trades and pools come from CoinGecko's indexed onchain data. The app does not call a Solana RPC node and does not parse transactions itself. Coverage is "what the provider indexed", not a complete history.

### Benchmark method

For base mint `B` and quote mint `Q`, executed price `E` is native quote amount divided by native base amount. Reference price `R` is the latest positive-volume, positive-close one-minute candle of the same pool that closed at or before the trade and at most 300 seconds earlier. For a base buy the gap is `(E / R - 1) x 10,000` bps, for a base sell `(1 - E / R) x 10,000` bps. This is a historical proxy: it does not isolate fees, price impact or order size. All arithmetic uses exact decimals.

Candle orientation was verified against live pool trades (see [`docs/g0-verification.md`](docs/g0-verification.md)).

## Architecture

```
Browser (React + Vite + Tailwind)  --same origin-->  Cloudflare Worker (TypeScript)  -->  CoinGecko onchain API
   apps/web                                             services/worker                    (key stays server-side)
```

- `apps/web`: React single-page app, two tabs (Review Wallet, Compare Pools), URL-addressable state, types generated from the OpenAPI contract.
- `services/worker`: API routes, provider adapter, pure domain modules (decimal math, pair comparison, direction verifier), in-memory caches. No database, nothing persisted.
- `docs/openapi.yaml`: single API contract. `npm run contract:check` fails on drift.
- `shared/`: verified pair registry and curated token labels.
- Tests use synthetic fixtures only. A network-audit E2E suite blocks real outbound traffic and checks that the API key never reaches browser requests, assets or responses.

## Run locally

Node.js **22.22.2** and npm **10.9.7**. From the repository root:

```bash
npm ci
cp services/worker/.dev.vars.example services/worker/.dev.vars   # add your CoinGecko key
cp apps/web/.env.example apps/web/.env.local                    # optional example wallet
npm run build
npm run dev:worker   # Worker on http://127.0.0.1:8787
npm run dev:web      # Vite on http://localhost:5173, proxies /api to the Worker
```

`npm run preview:worker` serves the built app and API on one origin instead. Without a key, or with `LIVE_ANALYSIS_ENABLED=false`, the Worker makes no CoinGecko calls.

Local files `.dev.vars` and `.env.local` are git-ignored. Never put credentials in `VITE_*` variables, they are public in the built assets.

### Configuration

| Variable | Where | Meaning |
|---|---|---|
| `COINGECKO_API_KEY` | `.dev.vars` / Worker secret | CoinGecko Pro key. Never in the browser. |
| `LIVE_ANALYSIS_ENABLED` | `.dev.vars` / `wrangler.jsonc` | `true` allows live CoinGecko calls. |
| `POOL_COMPARISON_ENABLED` | same | Enables same-pair comparison in Trade Detail. |
| `PAIR_POOL_COMPARISON_ENABLED` | same | Enables the Compare Pools route and tab. |
| `RUNTIME_DIRECTION_ENABLED` | same | Enables runtime direction checks. `true` in production, `false` in the base config. |
| `COINGECKO_ORIENTATION_VERIFIED` | `wrangler.jsonc` | `true` after candle orientation was verified. `false` disables benchmarks. |
| `VITE_EXAMPLE_WALLET_ADDRESS` | `apps/web/.env.local` | Optional public example wallet. |

Values in `.dev.vars` override `wrangler.jsonc` during `wrangler dev`.

### Tests

```bash
npm run contract:check
npm run typecheck
npm test
npx playwright install chromium
npm run test:e2e          # mocked UI suite, then the network audit
npm run scan:secrets      # no keys, .dev.vars or .env committed
```

If `docs/openapi.yaml` changes, run `npm run contract:generate` and commit the generated types.

## Limits to know

- Provider-indexed data only. Not complete transaction history.
- Benchmarks are historical one-minute closes. They are not quotes and say nothing about what a swap could have received.
- Very active wallets can push a listed trade out of the 30-row window. Inspecting it then shows "Trade no longer available" with a refresh action.
- The 30-reads-per-minute ceiling is per Worker isolate, not per API key. Demo-scale deployment assumed.
- Runtime direction checks need a swap inside the window. A 15-minute window verifies fewer quiet pools than a 60-minute window.
- Ranking needs at least two usable pools and 8 (15 min) or 30 (60 min) shared minutes. One verified pool alone is not ranked.

## Deploy (owner)

1. Verify live data: `npm run verify:g0 -- --wallet <active-public-address> --inactive <inactive-public-address>`.
2. Set the secret from `services/worker`: `npx wrangler secret put COINGECKO_API_KEY --env production`.
3. From the repository root run `npm run deploy` (contract check, typecheck, secret scan, build, bundle isolation check, deploy). Add `-- --sync-secret` to re-upload the key from `.dev.vars`.
4. `RUNTIME_DIRECTION_ENABLED` is `"true"` in the production environment. Live validation (coverage, p95 latency, manual direction cross-check) is still pending. To roll back, set it to `"false"` in `services/worker/wrangler.jsonc` and redeploy, no code change needed.
5. Cross-check three real rows in Explorer, one available and one unavailable benchmark, keyboard and mobile access, and attribution.

[Powered by CoinGecko API](https://www.coingecko.com/en/api/).

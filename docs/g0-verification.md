# Gate G0 — redacted live verification

Observed 2026-12-03 (UTC). Status: verified for sampled Solana wallet trades and Orca WSOL/USDC OHLCV.

- Positive public wallet: `8Stk…uyGD`; wallet trades HTTP 200, 50 first-page rows. A cursor was present and page two returned HTTP 200. Inactive control `7RC8…Vn2`: HTTP 200 with `data: []`.
- Observed `id`, `tx_hash`, `block_timestamp`, `pool_address`, `pool_dex`, both trade mints and amounts, and `volume_in_usd`. Wrapped SOL mint observed; no native SOL placeholder or repeated signature across distinct rows observed in this run. That does not rule out either representation elsewhere.
- Earlier cross-check matched public signature `3uNL…yasG` in both pool and wallet trades for Orca SOL/USDC pool `Czfq…44zE` (trade at `09:50:12Z`).
- Script-selected sample (not pinned to that signature): OHLCV HTTP 200, pair metadata matched the trade mints. The candle at start `s` appeared when `before_timestamp=s`, but not when `before_timestamp=s−1`; both requests returned HTTP 200. Eligible candle age: 36 seconds.
- Pinned Orca cross-check: `before_timestamp=1796291412`, `currency=token`, `token=base`, 1-minute buckets. Base metadata identified WSOL and quote identified USDC. Candle start `1796291340`, end `1796291400` (12 seconds before swap), close `65.29032327969489`, positive volume.
- Independent same-window cross-check: candle `[1796291760, 1796291820)` contained 32 returned pool trade rows. The last observed trade, at `1796291819`, exchanged 1174.037113 USDC and 18.07818502 WSOL. Quote divided by base gives `64.9422003205054` USDC/WSOL, matching the `currency=token&token=base` close to reported precision. `token=quote` returned `0.0153983079579189` for the same candle (product with base close ≈ 1). Volume was positive.
- For the same candle, `before_timestamp=s` included it and `before_timestamp=s−1` excluded it. Querying with the timestamp of a trade exactly at candle end (`1796291820`) also returned the closed candle. That trade exchanged 1592.375838 USDC and 24.524804112 WSOL (about 64.929197 USDC/WSOL).

- Runtime note: Node accepted `redirect: "error"` during this script run, but workerd rejects it before sending the request, which surfaced in local Worker preview as `502 UPSTREAM_UNAVAILABLE`. The Worker adapter now uses `redirect: "manual"` and rejects any `3xx` or opaque-redirect response, preserving the never-follow-redirects rule.

No credentials or raw upstream payloads retained. No runtime configuration changes or deployment.

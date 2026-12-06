import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verify, renderNote } from '../verify-g0.mjs';

const wallet = '11111111111111111111111111111111';
const pool = 'So11111111111111111111111111111111111111112';
const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const t = 1_800_000_035;

test('checks documented routes and candle boundaries without writing identifiers or credentials to the note', async () => {
  const requests = [];
  const trade = { id: 'private-row-id', attributes: {
    tx_hash: '1'.repeat(64), block_timestamp: new Date(t * 1000).toISOString(),
    pool_address: pool, pool_dex: 'Example', from_token_address: mint,
    to_token_address: pool, from_token_amount: '102', to_token_amount: '10',
    volume_in_usd: '102',
  } };
  const fetcher = async (url, init) => {
    requests.push(url);
    assert.equal(url.origin, 'https://pro-api.coingecko.com');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers['x-cg-pro-api-key'], 'secret-test-value');
    if (url.pathname.endsWith('/trades')) {
      return Response.json({ data: url.pathname.includes(`/wallets/${wallet}/`) ? [trade] : [] });
    }
    assert.equal(url.searchParams.get('currency'), 'token');
    assert.equal(url.searchParams.get('token'), 'base');
    const before = Number(url.searchParams.get('before_timestamp'));
    return Response.json({ meta: { base: { address: pool }, quote: { address: mint } }, data: { attributes: {
      ohlcv_list: [[1_799_999_940, 10, 10, 10, 10, 5], [1_800_000_000, 10, 10, 10, 10, 5]].filter(([s]) => s <= before),
    } } });
  };
  const note = renderNote(await verify({ wallet, inactive: mint, key: 'secret-test-value', fetcher }));
  assert.equal(requests.length, 5);
  assert.match(note, /start timestamp included: yes/i);
  assert.match(note, /manual verification required/i);
  for (const value of [wallet, mint, pool, 'secret-test-value', 'private-row-id']) assert.ok(!note.includes(value));
});

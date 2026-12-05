import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findSecretViolations } from '../scan-secrets.mjs';

const file = (path, content = '') => ({ path, content });
// Built at runtime so this test file does not trip the repository scan itself.
const KEY_NAME = ['COINGECKO', 'API', 'KEY'].join('_');

test('allows the documented templates and ordinary source', () => {
  assert.deepEqual(findSecretViolations([
    file('services/worker/.dev.vars.example', 'COINGECKO_API_KEY=replace_with_analyst_key\nLIVE_ANALYSIS_ENABLED=false\n'),
    file('apps/web/.env.example', 'VITE_EXAMPLE_WALLET_ADDRESS=replace_with_verified_public_solana_wallet\n'),
    file('README.md', 'Run `npx wrangler secret put COINGECKO_API_KEY --env production`.'),
    file('services/worker/src/providers/coingecko.ts', "headers: { 'x-cg-pro-api-key': apiKey }"),
  ]), []);
});

test('rejects tracked local secret files', () => {
  const found = findSecretViolations([
    file('services/worker/.dev.vars'), file('.env'), file('apps/web/.env.local'), file('services/worker/.dev.vars.production'),
  ]);
  assert.deepEqual(found.map(v => v.path), ['services/worker/.dev.vars', '.env', 'apps/web/.env.local', 'services/worker/.dev.vars.production']);
  assert.ok(found.every(v => v.reason === 'local secret file is tracked'));
});

test('rejects CoinGecko-style keys and assigned key values without echoing them', () => {
  const key = `CG-${'a1B2'.repeat(6)}`;
  const found = findSecretViolations([
    file('docs/notes.md', `header ${key}`),
    file('scripts/tmp.sh', `export ${KEY_NAME}="realvalue123456"`),
    file('services/worker/.dev.vars.example', `${KEY_NAME}=realvalue123456`),
  ]);
  assert.deepEqual(found.map(v => [v.path, v.line]), [['docs/notes.md', 1], ['scripts/tmp.sh', 1], ['services/worker/.dev.vars.example', 1]]);
  assert.ok(found.every(v => !JSON.stringify(v).includes(key) && !JSON.stringify(v).includes('realvalue123456')));
});

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const bundleForbidden = [
  /COINGECKO_API_KEY|x-cg-pro-api-key/i,
  /Prototype data/i,
  /View state frames/i,
  /(?:DesktopWalletLookup|DesktopTradesDetail|DesktopComparePools|DesktopCompareStates|MobileComparePools|MobileWalletLookup|MobileRecentPoolTrades|MobileTradeDetail)\.html/i,
  /8f62k9XqR7pN3vT2wY5zB4cM6hJ8nL1qP9rS7tV3mxfU/,
  /XsCP8mN4vR2wT9yB6cK3hJ7nL5qP1rS8tV4uW2zDq6aN/,
  /Dz9mK7pQ2rS4tV6wY8zB1cN3hJ5nL9qP7rS2tV4mbonk/,
];

const violations = [];
async function inspect(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) await inspect(file);
    else if (entry.name.startsWith('.env') || entry.name.startsWith('.dev.vars')) violations.push(file);
    else {
      const content = await readFile(file, 'utf8');
      if (bundleForbidden.some((pattern) => pattern.test(content))) violations.push(file);
    }
  }
}
await inspect('apps/web/dist');
for (const file of ['services/worker/src/index.ts', 'services/worker/wrangler.jsonc']) {
  if (/(?:test\/e2e|test\/fixtures|syntheticProvider|worker-entry\.ts|audit-entry\.ts)/i.test(await readFile(file, 'utf8'))) {
    violations.push(file);
  }
}
if (violations.length) {
  console.error('Unexpected secret markers or fixture references in:', ...violations);
  process.exitCode = 1;
} else console.log('Browser assets and hosted Worker entry/config passed isolation checks.');

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const violations = [];
async function inspect(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) await inspect(file);
    else if (entry.name.startsWith('.env') || entry.name.startsWith('.dev.vars')) violations.push(file);
    else if (/COINGECKO_API_KEY|x-cg-pro-api-key|Prototype data/i.test(await readFile(file, 'utf8'))) violations.push(file);
  }
}
await inspect('apps/web/dist');
for (const file of ['services/worker/src/index.ts', 'services/worker/wrangler.jsonc']) {
  if (/(?:test\/e2e|test\/fixtures|syntheticProvider|worker-entry\.ts)/i.test(await readFile(file, 'utf8'))) violations.push(file);
}
if (violations.length) {
  console.error('Unexpected secret markers or fixture references in:', ...violations);
  process.exitCode = 1;
} else console.log('Browser assets and hosted Worker entry/config passed isolation checks.');

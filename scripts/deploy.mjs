import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';

function run(cmd, args, opts = {}) {
  execFileSync(cmd, args, { stdio: 'inherit', ...opts });
}

function syncSecretFromDevVars() {
  const secretName = 'COINGECKO_API_KEY';
  const devVarsPath = join('services', 'worker', '.dev.vars');
  if (!existsSync(devVarsPath)) {
    throw new Error('services/worker/.dev.vars not found.');
  }
  const line = readFileSync(devVarsPath, 'utf8')
    .split(/\r?\n/)
    .find(entry => entry.startsWith(`${secretName}=`));
  if (!line) {
    throw new Error(`${secretName} not found in services/worker/.dev.vars.`);
  }
  const value = line.slice(secretName.length + 1).trim().replace(/^["']|["']$/g, '');
  if (!value) {
    throw new Error(`${secretName} is empty in services/worker/.dev.vars.`);
  }
  execFileSync(npx, ['wrangler', 'secret', 'put', secretName, '--env', 'production'], {
    cwd: join('services', 'worker'),
    input: value,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
}

const args = new Set(process.argv.slice(2));
if (!args.has('--skip-checks')) {
  run(npm, ['run', 'contract:check']);
  run(npm, ['run', 'typecheck']);
  run(npm, ['run', 'scan:secrets']);
}
run(npm, ['run', 'build']);
run('node', ['scripts/verify-bundle.mjs']);
if (args.has('--sync-secret')) {
  syncSecretFromDevVars();
}
run(npm, ['run', 'deploy:worker']);

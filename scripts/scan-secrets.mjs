#!/usr/bin/env node
// Repository secret scan (Constitution IV / SC-006). Reports file and line only, never the matched value.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const TEMPLATE_FILES = new Set(['services/worker/.dev.vars.example', 'apps/web/.env.example']);
const LOCAL_SECRET_FILE = /(?:^|\/)(?:\.dev\.vars(?:\..+)?|\.env(?:\..+)?)$/;
const PLACEHOLDER = /^(?:replace_with_[a-z0-9_]+|<[^>]*>|)$/i;
const ASSIGNED_KEY = /COINGECKO_API_KEY\s*=\s*["']?([^"'\s#\\]*)/g;
const COINGECKO_KEY = /\bCG-[A-Za-z0-9]{20,}\b/;

export function findSecretViolations(files) {
  const violations = [];
  for (const { path, content } of files) {
    if (LOCAL_SECRET_FILE.test(path) && !TEMPLATE_FILES.has(path)) {
      violations.push({ path, reason: 'local secret file is tracked' });
      continue;
    }
    content.split('\n').forEach((text, index) => {
      const assigned = [...text.matchAll(ASSIGNED_KEY)].some(match => !PLACEHOLDER.test(match[1]));
      if (assigned || COINGECKO_KEY.test(text)) violations.push({ path, line: index + 1, reason: 'possible CoinGecko API key' });
    });
  }
  return violations;
}

function repositoryFiles() {
  const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' });
  return listed.split('\0').filter(Boolean).flatMap(path => {
    let buffer;
    try { buffer = readFileSync(path); } catch { return []; }
    return buffer.includes(0) ? [] : [{ path, content: buffer.toString('utf8') }];
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const files = repositoryFiles();
  const violations = findSecretViolations(files);
  if (violations.length) {
    for (const v of violations) console.error(`${v.path}${v.line ? `:${v.line}` : ''} ${v.reason}`);
    process.exitCode = 1;
  } else console.log(`Secret scan passed (${files.length} files).`);
}

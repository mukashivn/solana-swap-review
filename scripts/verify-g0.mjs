import { readFile, writeFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { pathToFileURL } from 'node:url';

const origin = 'https://pro-api.coingecko.com/api/v3/onchain/networks/solana';
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const wrappedSol = 'So11111111111111111111111111111111111111112';
function address(value) {
  if (typeof value !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return false;
  let n = 0n;
  for (const c of value) n = n * 58n + BigInt(alphabet.indexOf(c));
  return (n ? Math.ceil(n.toString(16).length / 2) : 0) + value.match(/^1*/)[0].length === 32;
}

async function request(fetcher, key, path, query) {
  try {
    const response = await fetcher(new URL(`${origin}/${path}?${new URLSearchParams(query)}`), {
      headers: { accept: 'application/json', 'x-cg-pro-api-key': key },
      redirect: 'error', signal: AbortSignal.timeout(3000),
    });
    return { status: response.status, body: response.ok ? await response.json().catch(() => null) : null };
  } catch {
    return { status: null, body: null };
  }
}

export async function verify({ wallet, inactive, key, fetcher = fetch }) {
  if (!address(wallet) || !address(inactive) || wallet === inactive) throw new Error('Provide two distinct 32-byte public Solana addresses.');
  if (!key?.trim() || key === 'replace_with_analyst_key') throw new Error('Configure a CoinGecko Analyst key first.');
  const walletPage = (a, cursor) => request(fetcher, key, `wallets/${a}/trades`, {
    per_page: '50', include_anomalous: 'false', ...(cursor ? { cursor } : {}),
  });
  const [active, control] = await Promise.all([walletPage(wallet), walletPage(inactive)]);
  const rows = Array.isArray(active.body?.data) ? active.body.data.slice(0, 50) : [];
  const cursor = active.body?.meta?.next_cursor;
  const paged = typeof cursor === 'string' && cursor.length > 0 && cursor.length <= 4096;
  const next = paged ? await walletPage(wallet, cursor) : null;
  const all = [...rows, ...(Array.isArray(next?.body?.data) ? next.body.data.slice(0, 50) : [])];
  const fields = ['tx_hash', 'block_timestamp', 'pool_address', 'pool_dex', 'from_token_address', 'to_token_address', 'from_token_amount', 'to_token_amount', 'volume_in_usd'];
  const has = Object.fromEntries(['id', ...fields].map(field => [field, all.some(row => field === 'id' ? typeof row?.id === 'string' : row?.attributes && Object.hasOwn(row.attributes, field))]));
  const signatures = all.filter(row => typeof row?.id === 'string' && typeof row?.attributes?.tx_hash === 'string');
  const multiLeg = signatures.some(row => signatures.some(other => other.id !== row.id && other.attributes.tx_hash === row.attributes.tx_hash));
  const mints = all.flatMap(row => [row?.attributes?.from_token_address, row?.attributes?.to_token_address]);
  const chosen = all.find(row => address(row?.attributes?.pool_address) && Number.isFinite(Date.parse(row.attributes.block_timestamp)));
  const outcome = { active: active.status, control: control.status, activeRows: rows.length, controlEmpty: Array.isArray(control.body?.data) && control.body.data.length === 0,
    paged, next: next?.status ?? null, multiLeg, wrappedSol: mints.includes(wrappedSol), nativePlaceholder: mints.includes('11111111111111111111111111111111'), has };
  if (!chosen) return outcome;
  const a = chosen.attributes;
  const t = Math.floor(Date.parse(a.block_timestamp) / 1000);
  const get = before => request(fetcher, key, `pools/${a.pool_address}/ohlcv/minute`, {
    aggregate: '1', limit: '12', currency: 'token', token: 'base', include_empty_intervals: 'false', before_timestamp: String(before),
  });
  const tuples = reply => Array.isArray(reply.body?.data?.attributes?.ohlcv_list) ? reply.body.data.attributes.ohlcv_list.slice(0, 12) : [];
  const reply = await get(t);
  const base = reply.body?.meta?.base?.address;
  const quote = reply.body?.meta?.quote?.address;
  const buy = a.from_token_address === quote && a.to_token_address === base;
  const sell = a.from_token_address === base && a.to_token_address === quote;
  const pair = address(base) && address(quote) && base !== quote && (buy || sell);
  const dec = value => {
    const text = typeof value === 'number' || typeof value === 'string' ? String(value) : '';
    return /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(text) && text.length <= 80 && Number.isFinite(Number(text)) && Number(text) > 0 ? text : null;
  };
  const usable = tuples(reply).filter(x => Array.isArray(x) && Number.isSafeInteger(x[0]) && x[0] + 60 <= t && t - x[0] - 60 <= 300 && dec(x[4]) && dec(x[5])).sort((x, y) => y[0] - x[0]);
  const candle = usable[0];
  let edge;
  if (candle) {
    const s = candle[0];
    const [at, prior] = await Promise.all([get(s), get(s - 1)]);
    const included = result => tuples(result).some(tuple => tuple?.[0] === s);
    edge = { at: at.status, prior: prior.status, included: included(at), priorIncluded: included(prior) };
  }
  const q = dec(buy ? a.from_token_amount : a.to_token_amount);
  const b = dec(buy ? a.to_token_amount : a.from_token_amount);
  return { ...outcome, ohlcv: reply.status, pair, edge,
    sample: pair && candle && q && b ? { q, b, close: dec(candle[4]), age: t - candle[0] - 60 } : null };
}

export function renderNote(r) {
  const yes = value => value ? 'yes' : 'no';
  const status = value => value ?? 'not checked / no response';
  return [
    '# Gate G0 — redacted source observations', '',
    `- Active wallet HTTP: ${status(r.active)}; returned rows: ${r.activeRows}.`,
    `- Inactive wallet HTTP: ${status(r.control)}; empty: ${yes(r.controlEmpty)}.`,
    `- Cursor present: ${yes(r.paged)}; second page HTTP: ${status(r.next)}.`,
    `- Distinct rows share a signature: ${yes(r.multiLeg)}.`,
    `- Wrapped SOL mint present: ${yes(r.wrappedSol)}; native placeholder present: ${yes(r.nativePlaceholder)}.`,
    `- Observed fields: ${Object.entries(r.has).map(([k, v]) => `${k}=${yes(v)}`).join(', ')}.`,
    `- OHLCV HTTP: ${status(r.ohlcv)}; base/quote metadata matches trade mints: ${yes(r.pair)}.`,
    r.edge ? `- before_timestamp at s (HTTP ${status(r.edge.at)}), start timestamp included: ${yes(r.edge.included)}; at s−1 (HTTP ${status(r.edge.prior)}), start timestamp included: ${yes(r.edge.priorIncluded)}.` : '- Candle boundary not observed.',
    r.sample ? `- Hand arithmetic inputs: Q=${r.sample.q}; B=${r.sample.b}; prior close=${r.sample.close}; age=${r.sample.age}s.` : '- No eligible hand arithmetic sample.',
    '- Manual verification required: confirm quote-per-base orientation independently and document any mismatch before enabling live analysis.', '',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    const value = k => args.includes(k) ? args[args.indexOf(k) + 1] : undefined;
    const local = parseEnv(await readFile(new URL('../services/worker/.dev.vars', import.meta.url), 'utf8').catch(() => ''));
    const observation = await verify({ wallet: value('--wallet'), inactive: value('--inactive'), key: process.env.COINGECKO_API_KEY ?? local.COINGECKO_API_KEY });
    const note = renderNote(observation);
    process.stdout.write(note);
    if (!args.includes('--no-write')) await writeFile(new URL('../docs/g0-verification.md', import.meta.url), note, { flag: args.includes('--overwrite') ? 'w' : 'wx' });
    if (!observation.activeRows || !observation.controlEmpty || !observation.sample || !observation.edge || observation.edge.at !== 200 || observation.edge.prior !== 200) process.exitCode = 1;
  } catch (error) {
    const message = error instanceof Error && (error.message.startsWith('Provide two distinct') || error.message.startsWith('Configure a CoinGecko')) ? error.message : 'Could not complete G0 verification or write the report. Use --no-write or --overwrite if a report already exists.';
    console.error(message);
    process.exitCode = 1;
  }
}

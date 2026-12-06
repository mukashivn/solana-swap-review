import bs58 from 'bs58';

const address = (n: number) => bs58.encode(new Uint8Array(32).fill(n));
export const base = address(101);
export const quote = address(102);
export const pools = Array.from({ length: 5 }, (_, i) => address(103 + i));
export const now = Date.UTC(2026, 11, 6, 4, 15, 10);
export function discovery() {
  return {
    data: pools.map((pool, i) => ({
      type: 'pool', attributes: { address: pool, reserve_in_usd: String(1000 - i) },
      relationships: { base_token: { data: { type: 'token', id: base } }, quote_token: { data: { type: 'token', id: quote } } },
    })),
    included: [base, quote].map((mint) => ({ type: 'token', id: mint, attributes: { address: mint } })),
  };
}
export function history(pool: string, end: number) {
  const price = 10 + pools.indexOf(pool);
  return { meta: { base: { address: base }, quote: { address: quote } }, data: { attributes: {
    ohlcv_list: Array.from({ length: 12 }, (_, i) => [end - (i + 1) * 60, price, price, price, price, 10]),
  } } };
}

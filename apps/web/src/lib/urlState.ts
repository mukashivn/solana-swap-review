import { isSolanaAddress } from '../features/wallet-review/utils/address';

export type HomeTab = 'wallet' | 'compare';

export type ParsedHomeUrl = {
  tab: HomeTab;
  sellMint?: string;
  buyMint?: string;
  window?: 15 | 60;
  tradeId?: string;
  hint?: string;
};

export type SerializedHomeUrl = {
  tab: HomeTab;
  sellMint?: string;
  buyMint?: string;
  window?: 15 | 60;
  tradeId?: string;
};

export function parseHomeUrl(search: string): ParsedHomeUrl {
  const params = new URLSearchParams(search);
  const rawTab = params.get('tab');
  const tab: HomeTab = rawTab === 'compare' ? 'compare' : 'wallet';

  const result: ParsedHomeUrl = { tab };
  const rawTrade = params.get('trade');
  if (tab === 'wallet' && rawTrade) result.tradeId = rawTrade;

  const rawSell = params.get('sellMint');
  const rawBuy = params.get('buyMint');
  const rawWindow = params.get('window');
  if (rawWindow === '15') result.window = 15;
  else if (rawWindow === '60') result.window = 60;

  let sellValid = rawSell !== null ? isSolanaAddress(rawSell) : undefined;
  let buyValid = rawBuy !== null ? isSolanaAddress(rawBuy) : undefined;
  if (sellValid === false || buyValid === false) {
    result.hint = 'Ignored invalid token mint in URL.';
  }
  if (sellValid && buyValid && rawSell === rawBuy) {
    sellValid = false;
    buyValid = false;
    result.hint = 'Sell and buy tokens in URL must be different.';
  }
  if (sellValid && rawSell) result.sellMint = rawSell;
  if (buyValid && rawBuy) result.buyMint = rawBuy;

  return result;
}

export function serializeHomeUrl(state: SerializedHomeUrl): string {
  const params = new URLSearchParams();
  if (state.tab === 'compare') {
    params.set('tab', 'compare');
    if (state.sellMint) params.set('sellMint', state.sellMint);
    if (state.buyMint) params.set('buyMint', state.buyMint);
    if (state.window !== undefined) params.set('window', String(state.window));
  } else if (state.tradeId) {
    params.set('tab', 'wallet');
    params.set('trade', state.tradeId);
  }
  const query = params.toString();
  return query ? `/?${query}` : '/';
}

export function pushHomeUrl(state: SerializedHomeUrl): void {
  if (typeof window === 'undefined') return;
  const next = serializeHomeUrl(state);
  if (`${window.location.pathname}${window.location.search}` !== next) {
    window.history.pushState(null, '', next);
  }
}

export function replaceHomeUrl(state: SerializedHomeUrl): void {
  if (typeof window === 'undefined') return;
  const next = serializeHomeUrl(state);
  if (`${window.location.pathname}${window.location.search}` !== next) {
    window.history.replaceState(null, '', next);
  }
}

export function subscribePopState(onChange: (parsed: ParsedHomeUrl) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => onChange(parseHomeUrl(window.location.search));
  window.addEventListener('popstate', handler);
  return () => window.removeEventListener('popstate', handler);
}

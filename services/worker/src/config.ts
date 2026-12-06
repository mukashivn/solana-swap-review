export interface Env {
  LIVE_ANALYSIS_ENABLED?: string;
  POOL_COMPARISON_ENABLED?: string;
  RUNTIME_DIRECTION_ENABLED?: string;
  PAIR_POOL_COMPARISON_ENABLED?: string;
  COINGECKO_API_KEY?: string;
  COINGECKO_ORIENTATION_VERIFIED?: string;
  ANALYSIS_LIMITER: RateLimit;
  ASSETS: Fetcher;
}

export function getLiveApiKey(env: Pick<Env, 'LIVE_ANALYSIS_ENABLED' | 'COINGECKO_API_KEY'>): string | null {
  if (env.LIVE_ANALYSIS_ENABLED !== 'true') return null;
  const key = env.COINGECKO_API_KEY;
  // Do not accept missing, placeholder, or header-unsafe credentials.
  if (!key || key === 'replace_with_analyst_key' || /[^\x21-\x7e]/.test(key)) return null;
  return key;
}

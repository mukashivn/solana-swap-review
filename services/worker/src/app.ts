import type { components } from '../../../apps/web/src/lib/api/schema';
import { analysisRequestSchema, poolComparisonRequestSchema } from './domain/normalize';
import { pairComparisonRequestSchema } from './domain/pairComparison';
import { health } from './routes/health';

type Code = components['schemas']['ErrorEnvelope']['error']['code'];
type Route = 'health' | 'wallet-trades' | 'trade-analysis' | 'pool-comparison' | 'pair-pool-comparison' | 'token-metadata' | 'unknown';
export type RequestScope = {
  signal: AbortSignal;
  upstreamCalls: number;
  cacheHit: boolean;
  analysisOutcome?: 'available' | 'unavailable';
  deadlineFallback?: () => unknown;
  /** Overall route budget, set along with remainingMs on scopes created by the app. */
  deadlineMs?: number;
  startedAtMs?: number;
  remainingMs?: () => number;
};
export type Handler = (data: unknown, scope: RequestScope) => Promise<unknown>;
export type Limiter = { limit(input: { key: string }): Promise<{ success: boolean }> };
type Log = { requestId: string; statusClass: number; durationMs: number; route: Route; analysisOutcome?: string; upstreamCalls: number; cacheHit: boolean };

type Dependencies = {
  clock: () => number;
  liveEnabled: boolean;
  poolComparisonEnabled?: boolean;
  pairPoolComparisonEnabled?: boolean;
  runtimePoolDirectionEnabled?: boolean;
  limiter: Limiter;
  walletTrades?: Handler;
  tradeAnalysis?: Handler;
  poolComparison?: Handler;
  pairPoolComparison?: Handler;
  tokenMetadata?: Handler;
  assets?: { fetch(request: Request): Promise<Response> };
  log?: (entry: Log) => void;
};

export const POOL_COMPARISON_PATH = '/api/v1/pool-comparison';
export const PAIR_POOL_COMPARISON_PATH = '/api/v1/pair-pool-comparison';

const headers = {
  'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8',
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
};
const errors: Record<Code, [number, string]> = {
  NOT_FOUND: [404, 'API route not found.'], METHOD_NOT_ALLOWED: [405, 'HTTP method not allowed.'],
  INVALID_REQUEST: [400, 'Invalid request. Check the submitted values.'], TOO_LARGE: [413, 'The request body is too large.'],
  TRADE_NOT_FOUND: [404, 'This trade is outside the current wallet results.'], RATE_LIMITED: [429, 'Too many requests. Please wait before trying again.'],
  UPSTREAM_TIMEOUT: [504, 'The data provider took too long to respond.'], UPSTREAM_THROTTLED: [503, 'The data provider is temporarily throttled.'],
  UPSTREAM_SCHEMA: [502, 'The data provider returned unexpected data.'], UPSTREAM_UNAVAILABLE: [502, 'The data provider is temporarily unavailable.'],
  SERVICE_UNAVAILABLE: [503, 'Live analysis is currently offline.'], INTERNAL_ERROR: [500, 'Unexpected error. Please try again.'],
};
export class ApiError extends Error {
  constructor(readonly code: Code, readonly retryAfter?: number) { super(code); }
}

async function parseJson(request: Request, signal: AbortSignal): Promise<unknown> {
  if (request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') throw new ApiError('INVALID_REQUEST');
  if (Number(request.headers.get('Content-Length')) > 2048) throw new ApiError('TOO_LARGE');
  const reader = request.body?.getReader();
  if (!reader) throw new ApiError('INVALID_REQUEST');
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const bytes = new Uint8Array(2048);
  let count = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (count + value.byteLength > bytes.byteLength) { cancel(); throw new ApiError('TOO_LARGE'); }
      bytes.set(value, count);
      count += value.byteLength;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes.subarray(0, count)));
  } catch (error) {
    if (error instanceof ApiError || signal.aborted) throw error;
    throw new ApiError('INVALID_REQUEST');
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

function json(body: unknown, status = 200, extra?: Record<string, string>): Response {
  return Response.json(body, { status, headers: { ...headers, ...extra } });
}

function identify(path: string): Route {
  if (path === '/api/v1/health') return 'health';
  if (path === '/api/v1/wallet-trades') return 'wallet-trades';
  if (path === '/api/v1/trade-analysis') return 'trade-analysis';
  if (path === POOL_COMPARISON_PATH) return 'pool-comparison';
  if (path === PAIR_POOL_COMPARISON_PATH) return 'pair-pool-comparison';
  if (path === '/api/v1/token-metadata') return 'token-metadata';
  return 'unknown';
}

export function createApp(deps: Dependencies) {
  return {
    async fetch(request: Request): Promise<Response> {
      const pathname = new URL(request.url).pathname;
      if (pathname !== '/api' && !pathname.startsWith('/api/') && deps.assets) return deps.assets.fetch(request);
      const route = identify(pathname);
      const requestId = crypto.randomUUID();
      const started = deps.clock();
      const deadline = new AbortController();
      const comparison = route === 'pool-comparison';
      const pairComparison = route === 'pair-pool-comparison';
      const tenSecRoute = comparison || pairComparison;
      const deadlineMs = tenSecRoute ? 10_000 : 8_000;
      const remainingMs = () => Math.max(0, deadlineMs - Math.max(0, deps.clock() - started));
      const scope: RequestScope = { signal: deadline.signal, upstreamCalls: 0, cacheHit: false, deadlineMs, startedAtMs: started, remainingMs };
      let status = 500;
      const error = (e: ApiError, extra?: Record<string, string>) => {
        const [s, message] = errors[e.code];
        status = s;
        return json({ error: { code: e.code, message, requestId } }, s, {
          ...(typeof e.retryAfter === 'number' && Number.isSafeInteger(e.retryAfter) && e.retryAfter > 0 ? { 'Retry-After': String(e.retryAfter) } : {}), ...extra,
        });
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (route === 'unknown' || (comparison && deps.poolComparisonEnabled !== true) || (pairComparison && deps.pairPoolComparisonEnabled !== true)) {
          return error(new ApiError('NOT_FOUND'));
        }
        const allow = route === 'health' ? 'GET' : 'POST';
        if (request.method !== allow) return error(new ApiError('METHOD_NOT_ALLOWED'), { Allow: allow });
        if (route === 'health') { status = 200; return json(health(deps.poolComparisonEnabled, deps.pairPoolComparisonEnabled, deps.runtimePoolDirectionEnabled)); }
        const expired = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            const timeout = new ApiError('UPSTREAM_TIMEOUT');
            deadline.abort(timeout);
            reject(timeout);
          }, tenSecRoute ? remainingMs() : deadlineMs);
        });
        const payload = await Promise.race([expired, (async () => {
          const data = await parseJson(request, scope.signal);
          if (comparison && !poolComparisonRequestSchema.safeParse(data).success) throw new ApiError('INVALID_REQUEST');
          if (pairComparison && !pairComparisonRequestSchema.safeParse(data).success) throw new ApiError('INVALID_REQUEST');
          const quota = await deps.limiter.limit({ key: request.headers.get('CF-Connecting-IP') || 'local' });
          scope.signal.throwIfAborted();
          if (!quota.success) throw new ApiError('RATE_LIMITED', 60);
          if (!deps.liveEnabled) throw new ApiError('SERVICE_UNAVAILABLE');
          const handler = comparison
            ? deps.poolComparison
            : pairComparison
              ? deps.pairPoolComparison
              : route === 'wallet-trades' ? deps.walletTrades : route === 'token-metadata' ? deps.tokenMetadata : deps.tradeAnalysis;
          if (!handler) throw new ApiError('NOT_FOUND');
          return handler(data, scope);
        })()]);
        status = 200;
        return json(payload);
      } catch (e) {
        if (deadline.signal.aborted && scope.deadlineFallback) {
          status = 200;
          return json(scope.deadlineFallback());
        }
        return error(e instanceof ApiError ? e : new ApiError('INTERNAL_ERROR'));
      } finally {
        clearTimeout(timer);
        deps.log?.({ requestId, route, statusClass: Math.floor(status / 100), durationMs: Math.max(0, deps.clock() - started),
          analysisOutcome: scope.analysisOutcome, upstreamCalls: scope.upstreamCalls, cacheHit: scope.cacheHit });
      }
    },
  };
}

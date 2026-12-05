import type { components } from './schema';

export type ErrorEnvelope = components['schemas']['ErrorEnvelope'];
export type ServerErrorCode = ErrorEnvelope['error']['code'];
export type ApiErrorCode = ServerErrorCode | 'CLIENT_TIMEOUT' | 'NETWORK_ERROR' | 'INVALID_RESPONSE';

const serverErrorCodes = {
  NOT_FOUND: true,
  METHOD_NOT_ALLOWED: true,
  INVALID_REQUEST: true,
  TOO_LARGE: true,
  TRADE_NOT_FOUND: true,
  RATE_LIMITED: true,
  UPSTREAM_TIMEOUT: true,
  UPSTREAM_THROTTLED: true,
  UPSTREAM_SCHEMA: true,
  UPSTREAM_UNAVAILABLE: true,
  SERVICE_UNAVAILABLE: true,
  INTERNAL_ERROR: true,
} satisfies Record<ServerErrorCode, true>;

export class ApiError extends Error {
  readonly status?: number;
  readonly requestId?: string;
  readonly retryAfterSeconds?: number;

  constructor(
    readonly code: ApiErrorCode,
    message: string,
    details: { status?: number; requestId?: string; retryAfterSeconds?: number } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = details.status;
    this.requestId = details.requestId;
    this.retryAfterSeconds = details.retryAfterSeconds;
  }
}

export function isErrorEnvelope(value: unknown): value is ErrorEnvelope {
  if (!value || typeof value !== 'object' || !('error' in value)) return false;
  const { error } = value;
  return !!error && typeof error === 'object'
    && 'code' in error && typeof error.code === 'string' && Object.hasOwn(serverErrorCodes, error.code)
    && 'message' in error && typeof error.message === 'string' && error.message.length <= 240
    && 'requestId' in error && typeof error.requestId === 'string' && error.requestId.length <= 100;
}

// The API sends only positive delta-seconds, not HTTP dates.
export function parseRetryAfter(header: string | null): number | undefined {
  const value = header?.trim();
  if (!value || !/^\d+$/.test(value)) return undefined;
  const seconds = Number(value);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : undefined;
}

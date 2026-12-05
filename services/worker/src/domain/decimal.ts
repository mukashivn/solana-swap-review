import Decimal from 'decimal.js';

const MAX_DECIMAL_LENGTH = 80;
const PLAIN_DECIMAL = /^-?[0-9]+(?:\.[0-9]+)?$/;
// Constructor preserves every input digit; precision controls arithmetic only.
const DomainDecimal = Decimal.clone({ precision: 48 });

export function parseDecimal(value: unknown): Decimal | null {
  if (typeof value !== 'string' || value.length > MAX_DECIMAL_LENGTH || value.trim() !== value || !PLAIN_DECIMAL.test(value)) {
    return null;
  }
  const decimal = new DomainDecimal(value);
  return decimal.isFinite() ? decimal : null;
}

export function parsePositiveDecimal(value: unknown): Decimal | null {
  const decimal = parseDecimal(value);
  return decimal?.gt(0) ? decimal : null;
}

/** OHLCV tuples carry numbers rather than strings; do not use for exact token amounts. */
export function parseNumericDecimal(value: unknown): Decimal | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
    return null;
  }
  return new DomainDecimal(value.toString());
}

export function serializeDecimal(value: Decimal): string | null {
  if (!value.isFinite()) return null;
  if (value.isZero()) return '0';

  // Check output size before formatting so extreme exponents cannot allocate huge strings.
  const fraction = value.decimalPlaces();
  const length = Number(value.isNegative()) + Math.max(1, value.e + 1) + (fraction > 0 ? fraction + 1 : 0);
  return length <= MAX_DECIMAL_LENGTH ? value.toFixed() : null;
}

import bs58 from 'bs58';

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

function hasDecodedLength(value: unknown, pattern: RegExp, bytes: number): value is string {
  return typeof value === 'string' && pattern.test(value) && bs58.decodeUnsafe(value)?.length === bytes;
}

export function isAddress(value: unknown): value is string {
  return hasDecodedLength(value, ADDRESS, 32);
}

export function isSignature(value: unknown): value is string {
  return hasDecodedLength(value, SIGNATURE, 64);
}

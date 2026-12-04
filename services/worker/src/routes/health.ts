export function health(poolComparisonEnabled = false): { status: 'ok'; features?: { poolComparison: true } } {
  return poolComparisonEnabled ? { status: 'ok', features: { poolComparison: true } } : { status: 'ok' };
}

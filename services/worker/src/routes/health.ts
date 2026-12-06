export function health(
  poolComparisonEnabled = false,
  pairPoolComparisonEnabled = false,
  runtimePoolDirectionEnabled = false,
): { status: 'ok'; features?: { poolComparison?: true; pairPoolComparison?: boolean; runtimePoolDirection?: true } } {
  const features: { poolComparison?: true; pairPoolComparison?: boolean; runtimePoolDirection?: true } = {};
  if (poolComparisonEnabled) features.poolComparison = true;
  if (pairPoolComparisonEnabled) features.pairPoolComparison = true;
  if (pairPoolComparisonEnabled && runtimePoolDirectionEnabled) features.runtimePoolDirection = true;
  return Object.keys(features).length > 0 ? { status: 'ok', features } : { status: 'ok' };
}

import Decimal from 'decimal.js';
import { isAddress } from './base58';
import { parseNumericDecimal, parsePositiveDecimal } from './decimal';

export type Orientation = 'sell_is_base' | 'sell_is_quote';
export type Conversion = 'as_is' | 'reciprocal';
export type OrientationConfig =
  | { mode: 'mint'; conversion: Conversion }
  | { mode: 'base_literal' }
  | { mode: 'unverified' };

export type CandleSample = {
  meta?: { baseMint: string; quoteMint: string } | null;
  openTimestamp?: number | null;
  close?: string | number | null;
  volume?: string | number | null;
};

export type AnchorReferenceInput = {
  poolAddress: string;
  minuteStart: number;
  referenceMinuteStart?: number | null;
  baseMint: string;
  quoteMint: string;
  quoteAmount?: string | number | null;
  baseAmount?: string | number | null;
  completeCoverage?: boolean;
  unambiguousFinalSwap?: boolean;
};

export type PoolProbeEvidence = {
  poolAddress: string;
  discoveryBaseMint: string;
  discoveryQuoteMint: string;
  targetMinuteStart: number;
  anchor?: CandleSample | null;
  reference?: AnchorReferenceInput | null;
  mintResponses: Partial<Record<string, CandleSample | null>>;
};

export type OrientationEvidenceRow = {
  poolAddress: string;
  discoveryBaseMint: string;
  discoveryQuoteMint: string;
  sellMint: string;
  orientation: Orientation;
  anchorVerified: boolean;
  mintConsistent: boolean;
  conversion?: Conversion;
  rowMode: OrientationConfig['mode'];
  productDiagnosticOk: boolean | null;
};

export type OrientationDecisionResult =
  | {
      status: 'ok';
      modes: Record<Orientation, OrientationConfig>;
      rows: OrientationEvidenceRow[];
    }
  | {
      status: 'STOP';
      orientation: Orientation;
      reason: string;
      rows: OrientationEvidenceRow[];
    };

const ONE = new Decimal(1);
const TOLERANCE = new Decimal('0.001'); // ±0.1%
const PRODUCT_MIN = new Decimal('0.99');
const PRODUCT_MAX = new Decimal('1.01');

function toPositiveDecimal(value: unknown): Decimal | null {
  if (typeof value === 'string') return parsePositiveDecimal(value);
  if (typeof value === 'number') {
    const dec = parseNumericDecimal(value);
    return dec?.gt(0) ? dec : null;
  }
  return null;
}

function withinTolerance(actual: Decimal, expected: Decimal): boolean {
  return actual.div(expected).minus(ONE).abs().lte(TOLERANCE);
}

function hasOrderedMeta(sample: CandleSample | null | undefined, baseMint: string, quoteMint: string): boolean {
  return sample?.meta?.baseMint === baseMint && sample?.meta?.quoteMint === quoteMint;
}

function validSampleAtMinute(
  sample: CandleSample | null | undefined,
  baseMint: string,
  quoteMint: string,
  targetMinuteStart: number,
): Decimal | null {
  if (!sample || sample.openTimestamp !== targetMinuteStart) return null;
  if (!hasOrderedMeta(sample, baseMint, quoteMint)) return null;
  const close = toPositiveDecimal(sample.close);
  const volume = toPositiveDecimal(sample.volume);
  return close && volume ? close : null;
}

function verifyAnchor(probe: PoolProbeEvidence): { verified: boolean; anchorClose: Decimal | null } {
  const { poolAddress, discoveryBaseMint, discoveryQuoteMint, targetMinuteStart, anchor, reference } = probe;
  if (!isAddress(poolAddress) || !isAddress(discoveryBaseMint) || !isAddress(discoveryQuoteMint) || discoveryBaseMint === discoveryQuoteMint) {
    return { verified: false, anchorClose: null };
  }
  const anchorClose = validSampleAtMinute(anchor, discoveryBaseMint, discoveryQuoteMint, targetMinuteStart);
  if (!anchorClose || !reference) return { verified: false, anchorClose };
  if (
    reference.completeCoverage !== true ||
    reference.unambiguousFinalSwap !== true ||
    reference.poolAddress !== poolAddress ||
    reference.baseMint !== discoveryBaseMint ||
    reference.quoteMint !== discoveryQuoteMint ||
    reference.minuteStart !== targetMinuteStart ||
    (reference.referenceMinuteStart ?? reference.minuteStart) !== targetMinuteStart
  ) {
    return { verified: false, anchorClose };
  }
  const quoteAmount = toPositiveDecimal(reference.quoteAmount);
  const baseAmount = toPositiveDecimal(reference.baseAmount);
  if (!quoteAmount || !baseAmount) return { verified: false, anchorClose };
  const refQuotePerBase = quoteAmount.div(baseAmount);
  return { verified: withinTolerance(anchorClose, refQuotePerBase), anchorClose };
}

function evaluateMintDirection(
  probe: PoolProbeEvidence,
  sellMint: string,
  anchorClose: Decimal | null,
): { consistent: boolean; conversion?: Conversion } {
  if (!anchorClose) return { consistent: false };
  const { discoveryBaseMint, discoveryQuoteMint, targetMinuteStart, mintResponses } = probe;
  const sample = mintResponses[sellMint];
  const mintClose = validSampleAtMinute(sample, discoveryBaseMint, discoveryQuoteMint, targetMinuteStart);
  if (!mintClose) return { consistent: false };

  const anchorConverted = sellMint === discoveryBaseMint ? anchorClose : ONE.div(anchorClose);
  const asIsOk = withinTolerance(mintClose, anchorConverted);
  const reciprocalOk = withinTolerance(ONE.div(mintClose), anchorConverted);
  // Require exactly one conversion within ±0.1%; both (close ≈ 1) or neither fails M(d).
  if (asIsOk && !reciprocalOk) return { consistent: true, conversion: 'as_is' };
  if (!asIsOk && reciprocalOk) return { consistent: true, conversion: 'reciprocal' };
  return { consistent: false };
}

function computeProductDiagnostic(probe: PoolProbeEvidence): boolean | null {
  const baseSample = validSampleAtMinute(
    probe.mintResponses[probe.discoveryBaseMint],
    probe.discoveryBaseMint,
    probe.discoveryQuoteMint,
    probe.targetMinuteStart,
  );
  const quoteSample = validSampleAtMinute(
    probe.mintResponses[probe.discoveryQuoteMint],
    probe.discoveryBaseMint,
    probe.discoveryQuoteMint,
    probe.targetMinuteStart,
  );
  if (!baseSample || !quoteSample) return null;
  const product = baseSample.times(quoteSample);
  return product.gte(PRODUCT_MIN) && product.lte(PRODUCT_MAX);
}

/** Evaluates research R2 evidence predicates and decision table across probed pools. */
export function decideOrientationMode(probes: readonly PoolProbeEvidence[]): OrientationDecisionResult {
  const rows: OrientationEvidenceRow[] = [];

  for (const probe of probes) {
    const { verified: anchorVerified, anchorClose } = verifyAnchor(probe);
    const productDiagnosticOk = computeProductDiagnostic(probe);
    const directions: readonly [string, Orientation][] = [
      [probe.discoveryBaseMint, 'sell_is_base'],
      [probe.discoveryQuoteMint, 'sell_is_quote'],
    ];

    for (const [sellMint, orientation] of directions) {
      const { consistent, conversion } = evaluateMintDirection(probe, sellMint, anchorClose);
      const rowMode: OrientationConfig['mode'] = !anchorVerified ? 'unverified' : consistent ? 'mint' : 'base_literal';
      rows.push({
        poolAddress: probe.poolAddress,
        discoveryBaseMint: probe.discoveryBaseMint,
        discoveryQuoteMint: probe.discoveryQuoteMint,
        sellMint,
        orientation,
        anchorVerified,
        mintConsistent: consistent,
        ...(rowMode === 'mint' && conversion ? { conversion } : {}),
        rowMode,
        productDiagnosticOk,
      });
    }
  }

  const modes: Record<Orientation, OrientationConfig> = {
    sell_is_base: { mode: 'unverified' },
    sell_is_quote: { mode: 'unverified' },
  };

  for (const orientation of ['sell_is_base', 'sell_is_quote'] as const) {
    const group = rows.filter((row) => row.orientation === orientation);
    if (group.length === 0) {
      modes[orientation] = { mode: 'unverified' };
      continue;
    }
    const first = group[0]!;
    const conflict = group.find(
      (row) => row.rowMode !== first.rowMode || (first.rowMode === 'mint' && row.conversion !== first.conversion),
    );
    if (conflict) {
      return {
        status: 'STOP',
        orientation,
        reason: `Disagreement in ${orientation}: ${first.poolAddress} yielded (${first.rowMode}${first.conversion ? `:${first.conversion}` : ''}) vs ${conflict.poolAddress} (${conflict.rowMode}${conflict.conversion ? `:${conflict.conversion}` : ''}).`,
        rows,
      };
    }
    if (first.rowMode === 'mint' && first.conversion) {
      modes[orientation] = { mode: 'mint', conversion: first.conversion };
    } else if (first.rowMode === 'base_literal') {
      modes[orientation] = { mode: 'base_literal' };
    } else {
      modes[orientation] = { mode: 'unverified' };
    }
  }

  return { status: 'ok', modes, rows };
}

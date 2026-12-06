import { describe, expect, it } from 'vitest';
import { decideOrientationMode, type PoolProbeEvidence } from '../../src/domain/orientationMode';

const WSOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const POOL_SOL_BASE = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
const POOL_USDC_BASE = '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2';
const MINUTE = 1_796_291_760;

function makeValidPool(overrides: Partial<PoolProbeEvidence> = {}): PoolProbeEvidence {
  return {
    poolAddress: POOL_SOL_BASE,
    discoveryBaseMint: WSOL,
    discoveryQuoteMint: USDC,
    targetMinuteStart: MINUTE,
    reference: {
      poolAddress: POOL_SOL_BASE,
      minuteStart: MINUTE,
      referenceMinuteStart: MINUTE,
      baseMint: WSOL,
      quoteMint: USDC,
      quoteAmount: '1300',
      baseAmount: '10',
      completeCoverage: true,
      unambiguousFinalSwap: true,
    },
    anchor: {
      meta: { baseMint: WSOL, quoteMint: USDC },
      openTimestamp: MINUTE,
      close: 130,
      volume: 5000,
    },
    mintResponses: {
      [WSOL]: {
        meta: { baseMint: WSOL, quoteMint: USDC },
        openTimestamp: MINUTE,
        close: 130,
        volume: 5000,
      },
      [USDC]: {
        meta: { baseMint: WSOL, quoteMint: USDC },
        openTimestamp: MINUTE,
        close: '0.007692307692307692' as unknown as number,
        volume: 5000,
      },
    },
    ...overrides,
  };
}

describe('decideOrientationMode (R2 decision table)', () => {
  it('returns mint when anchor is verified and M(d) passes with unique conversion (as_is or reciprocal)', () => {
    const reciprocalPool = makeValidPool({
      poolAddress: POOL_USDC_BASE,
      discoveryBaseMint: USDC,
      discoveryQuoteMint: WSOL,
      reference: {
        poolAddress: POOL_USDC_BASE,
        minuteStart: MINUTE,
        referenceMinuteStart: MINUTE,
        baseMint: USDC,
        quoteMint: WSOL,
        quoteAmount: '10',
        baseAmount: '1300',
        completeCoverage: true,
        unambiguousFinalSwap: true,
      },
      anchor: {
        meta: { baseMint: USDC, quoteMint: WSOL },
        openTimestamp: MINUTE,
        close: 1 / 130,
        volume: 5000,
      },
      mintResponses: {
        // Provider returns 130 for sell=USDC (reciprocal of anchor 1/130) and 130 for sell=WSOL (as_is vs 1/anchor)
        [USDC]: {
          meta: { baseMint: USDC, quoteMint: WSOL },
          openTimestamp: MINUTE,
          close: 130,
          volume: 5000,
        },
        [WSOL]: {
          meta: { baseMint: USDC, quoteMint: WSOL },
          openTimestamp: MINUTE,
          close: 130,
          volume: 5000,
        },
      },
    });

    const result = decideOrientationMode([reciprocalPool]);
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.modes.sell_is_base).toEqual({ mode: 'mint', conversion: 'reciprocal' });
    expect(result.modes.sell_is_quote).toEqual({ mode: 'mint', conversion: 'as_is' });
  });

  it('maps directions correctly for base=wSOL and base=USDC pools when both use consistent conversions', () => {
    const wsolPool = makeValidPool({
      mintResponses: {
        [WSOL]: { meta: { baseMint: WSOL, quoteMint: USDC }, openTimestamp: MINUTE, close: 130, volume: 100 },
        [USDC]: { meta: { baseMint: WSOL, quoteMint: USDC }, openTimestamp: MINUTE, close: 1 / 130, volume: 100 },
      },
    });
    const usdcPool = makeValidPool({
      poolAddress: POOL_USDC_BASE,
      discoveryBaseMint: USDC,
      discoveryQuoteMint: WSOL,
      reference: {
        poolAddress: POOL_USDC_BASE,
        minuteStart: MINUTE,
        baseMint: USDC,
        quoteMint: WSOL,
        quoteAmount: '10',
        baseAmount: '1300',
        completeCoverage: true,
        unambiguousFinalSwap: true,
      },
      anchor: { meta: { baseMint: USDC, quoteMint: WSOL }, openTimestamp: MINUTE, close: 1 / 130, volume: 100 },
      mintResponses: {
        [USDC]: { meta: { baseMint: USDC, quoteMint: WSOL }, openTimestamp: MINUTE, close: 1 / 130, volume: 100 },
        [WSOL]: { meta: { baseMint: USDC, quoteMint: WSOL }, openTimestamp: MINUTE, close: 130, volume: 100 },
      },
    });

    const result = decideOrientationMode([wsolPool, usdcPool]);
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.modes.sell_is_base).toEqual({ mode: 'mint', conversion: 'as_is' });
    expect(result.modes.sell_is_quote).toEqual({ mode: 'mint', conversion: 'as_is' });
    expect(result.rows.find((r) => r.poolAddress === POOL_SOL_BASE && r.sellMint === WSOL)?.orientation).toBe('sell_is_base');
    expect(result.rows.find((r) => r.poolAddress === POOL_SOL_BASE && r.sellMint === USDC)?.orientation).toBe('sell_is_quote');
    expect(result.rows.find((r) => r.poolAddress === POOL_USDC_BASE && r.sellMint === USDC)?.orientation).toBe('sell_is_base');
    expect(result.rows.find((r) => r.poolAddress === POOL_USDC_BASE && r.sellMint === WSOL)?.orientation).toBe('sell_is_quote');
  });

  it('returns unverified when anchor is false even if mint responses are mutual inverses (product ≈ 1)', () => {
    const pool = makeValidPool({
      reference: null,
      anchor: { meta: { baseMint: WSOL, quoteMint: USDC }, openTimestamp: MINUTE, close: 130, volume: 100 },
      mintResponses: {
        [WSOL]: { meta: { baseMint: WSOL, quoteMint: USDC }, openTimestamp: MINUTE, close: 130, volume: 100 },
        [USDC]: { meta: { baseMint: WSOL, quoteMint: USDC }, openTimestamp: MINUTE, close: 1 / 130, volume: 100 },
      },
    });

    const result = decideOrientationMode([pool]);
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.modes.sell_is_base).toEqual({ mode: 'unverified' });
    expect(result.modes.sell_is_quote).toEqual({ mode: 'unverified' });
    expect(result.rows.every((r) => r.productDiagnosticOk === true && !r.anchorVerified)).toBe(true);
  });

  it('returns base_literal when anchor is true and mint candle is missing', () => {
    const pool = makeValidPool({
      mintResponses: {
        [WSOL]: { meta: { baseMint: WSOL, quoteMint: USDC }, openTimestamp: MINUTE, close: 130, volume: 100 },
      },
    });
    const result = decideOrientationMode([pool]);
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.modes.sell_is_base).toEqual({ mode: 'mint', conversion: 'as_is' });
    expect(result.modes.sell_is_quote).toEqual({ mode: 'base_literal' });
  });

  it('handles forward passing and reversed failing even when product is within ±1% (reversed close off anchor > 0.1%)', () => {
    const pool = makeValidPool({
      mintResponses: {
        [WSOL]: { meta: { baseMint: WSOL, quoteMint: USDC }, openTimestamp: MINUTE, close: 130, volume: 100 },
        // Product 130 * (1/130 * 1.005) = 1.005 ∈ [0.99, 1.01], but off anchor (1/130) by 0.5% > 0.1%
        [USDC]: { meta: { baseMint: WSOL, quoteMint: USDC }, openTimestamp: MINUTE, close: (1 / 130) * 1.005, volume: 100 },
      },
    });

    const result = decideOrientationMode([pool]);
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.modes.sell_is_base).toEqual({ mode: 'mint', conversion: 'as_is' });
    expect(result.modes.sell_is_quote).toEqual({ mode: 'base_literal' });
    expect(result.rows.find((r) => r.orientation === 'sell_is_quote')?.productDiagnosticOk).toBe(true);
  });

  it('fails M(d) -> base_literal when mint response meta mismatches discovery order (anchor meta OK)', () => {
    const pool = makeValidPool({
      mintResponses: {
        [WSOL]: { meta: { baseMint: USDC, quoteMint: WSOL }, openTimestamp: MINUTE, close: 130, volume: 100 },
        [USDC]: { meta: { baseMint: WSOL, quoteMint: USDC }, openTimestamp: MINUTE, close: 1 / 130, volume: 100 },
      },
    });
    const result = decideOrientationMode([pool]);
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.modes.sell_is_base).toEqual({ mode: 'base_literal' });
    expect(result.modes.sell_is_quote).toEqual({ mode: 'mint', conversion: 'as_is' });
  });

  it('fails M(d) -> base_literal when both conversions fall within ±0.1% (close ≈ 1) or neither does', () => {
    const nearOnePool = makeValidPool({
      reference: {
        poolAddress: POOL_SOL_BASE,
        minuteStart: MINUTE,
        baseMint: WSOL,
        quoteMint: USDC,
        quoteAmount: '1000',
        baseAmount: '1000',
        completeCoverage: true,
        unambiguousFinalSwap: true,
      },
      anchor: { meta: { baseMint: WSOL, quoteMint: USDC }, openTimestamp: MINUTE, close: 1, volume: 100 },
      mintResponses: {
        [WSOL]: { meta: { baseMint: WSOL, quoteMint: USDC }, openTimestamp: MINUTE, close: 1.0002, volume: 100 },
        [USDC]: { meta: { baseMint: WSOL, quoteMint: USDC }, openTimestamp: MINUTE, close: 1.5, volume: 100 },
      },
    });

    const result = decideOrientationMode([nearOnePool]);
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.modes.sell_is_base).toEqual({ mode: 'base_literal' });
    expect(result.modes.sell_is_quote).toEqual({ mode: 'base_literal' });
  });

  it('emits STOP when two mint rows of the same orientation require different conversions (as_is vs reciprocal)', () => {
    const pool1 = makeValidPool({
      poolAddress: POOL_SOL_BASE,
      mintResponses: {
        [WSOL]: { meta: { baseMint: WSOL, quoteMint: USDC }, openTimestamp: MINUTE, close: 130, volume: 100 },
        [USDC]: { meta: { baseMint: WSOL, quoteMint: USDC }, openTimestamp: MINUTE, close: 1 / 130, volume: 100 },
      },
    });
    const pool2 = makeValidPool({
      poolAddress: POOL_USDC_BASE,
      discoveryBaseMint: USDC,
      discoveryQuoteMint: WSOL,
      reference: {
        poolAddress: POOL_USDC_BASE,
        minuteStart: MINUTE,
        baseMint: USDC,
        quoteMint: WSOL,
        quoteAmount: '10',
        baseAmount: '1300',
        completeCoverage: true,
        unambiguousFinalSwap: true,
      },
      anchor: { meta: { baseMint: USDC, quoteMint: WSOL }, openTimestamp: MINUTE, close: 1 / 130, volume: 100 },
      mintResponses: {
        [USDC]: { meta: { baseMint: USDC, quoteMint: WSOL }, openTimestamp: MINUTE, close: 130, volume: 100 }, // needs reciprocal
        [WSOL]: { meta: { baseMint: USDC, quoteMint: WSOL }, openTimestamp: MINUTE, close: 130, volume: 100 },
      },
    });

    const result = decideOrientationMode([pool1, pool2]);
    expect(result.status).toBe('STOP');
    if (result.status !== 'STOP') return;
    expect(result.orientation).toBe('sell_is_base');
  });

  it('emits STOP when pools of the same orientation disagree on mode', () => {
    const pool1 = makeValidPool();
    const pool2 = makeValidPool({
      poolAddress: POOL_USDC_BASE,
      discoveryBaseMint: USDC,
      discoveryQuoteMint: WSOL,
      reference: null, // fails A -> unverified while pool1 is mint
      anchor: { meta: { baseMint: USDC, quoteMint: WSOL }, openTimestamp: MINUTE, close: 1 / 130, volume: 100 },
    });

    const result = decideOrientationMode([pool1, pool2]);
    expect(result.status).toBe('STOP');
  });

  it('returns unverified when no pool was probed for an orientation', () => {
    const result = decideOrientationMode([]);
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.modes.sell_is_base).toEqual({ mode: 'unverified' });
    expect(result.modes.sell_is_quote).toEqual({ mode: 'unverified' });
  });

  it('fails anchor A on missing reference, wrong minute, ambiguous final swap, incomplete coverage, and tolerance boundary', () => {
    // Missing coverage
    const incomplete = decideOrientationMode([
      makeValidPool({
        reference: {
          poolAddress: POOL_SOL_BASE,
          minuteStart: MINUTE,
          baseMint: WSOL,
          quoteMint: USDC,
          quoteAmount: '1300',
          baseAmount: '10',
          completeCoverage: false,
          unambiguousFinalSwap: true,
        },
      }),
    ]);
    expect(incomplete.status === 'ok' && incomplete.modes.sell_is_base.mode).toBe('unverified');

    // Ambiguous final swap
    const ambiguous = decideOrientationMode([
      makeValidPool({
        reference: {
          poolAddress: POOL_SOL_BASE,
          minuteStart: MINUTE,
          baseMint: WSOL,
          quoteMint: USDC,
          quoteAmount: '1300',
          baseAmount: '10',
          completeCoverage: true,
          unambiguousFinalSwap: false,
        },
      }),
    ]);
    expect(ambiguous.status === 'ok' && ambiguous.modes.sell_is_base.mode).toBe('unverified');

    // Wrong minute
    const wrongMin = decideOrientationMode([
      makeValidPool({
        reference: {
          poolAddress: POOL_SOL_BASE,
          minuteStart: MINUTE,
          referenceMinuteStart: MINUTE - 60,
          baseMint: WSOL,
          quoteMint: USDC,
          quoteAmount: '1300',
          baseAmount: '10',
          completeCoverage: true,
          unambiguousFinalSwap: true,
        },
      }),
    ]);
    expect(wrongMin.status === 'ok' && wrongMin.modes.sell_is_base.mode).toBe('unverified');

    // Tolerance boundary: exactly 0.1% passes, 0.11% fails
    const passBoundary = decideOrientationMode([
      makeValidPool({
        anchor: { meta: { baseMint: WSOL, quoteMint: USDC }, openTimestamp: MINUTE, close: 130.13, volume: 100 },
        mintResponses: {
          [WSOL]: { meta: { baseMint: WSOL, quoteMint: USDC }, openTimestamp: MINUTE, close: 130.13, volume: 100 },
        },
      }),
    ]);
    expect(passBoundary.status === 'ok' && passBoundary.modes.sell_is_base).toEqual({ mode: 'mint', conversion: 'as_is' });

    const failBoundary = decideOrientationMode([
      makeValidPool({
        anchor: { meta: { baseMint: WSOL, quoteMint: USDC }, openTimestamp: MINUTE, close: 130.143, volume: 100 },
      }),
    ]);
    expect(failBoundary.status === 'ok' && failBoundary.modes.sell_is_base.mode).toBe('unverified');
  });
});

import { useId, useRef } from 'react';
import { Attribution } from '../../../components/Attribution';
import { Icon } from '../../../components/Icons';
import type { components } from '../../../lib/api/schema';
import type { ComparisonState } from '../hooks/useWalletReview';
import type { PoolTrade } from '../types';
import { shortenAddress } from '../utils/address';
import { formatBps, formatCandleInterval, formatDecimal, formatUtc, roundDisplayGap } from '../utils/formatting';
import { tokenLabel } from '../utils/tokenMetadata';
import { useTokenLabels } from './TokenName';
import { CopyIdentifier } from './CopyIdentifier';
import { StatusBanner } from './StatusBanner';

type AvailableV2 = components['schemas']['AvailablePoolComparisonV2'];
type UnavailableReason = components['schemas']['UnavailablePoolComparison']['reason'];

const DISCLAIMER = 'Historical closing prices. Actual swap output depends on order size, fees and liquidity.';

const unavailableNotice: Record<UnavailableReason, string> = {
  PRIMARY_UNAVAILABLE: 'No usable prior close on the actual pool.',
  NO_PEER_POOL: 'No other pool with this exact pair was found in the checked candidates.',
  NO_ALIGNED_PEER_CANDLE: 'No comparable pool had data for this minute',
  PEER_DATA_UNAVAILABLE: 'Some alternative pool data could not be loaded',
};

function gapDisplay(value: string) {
  const rounded = roundDisplayGap(value);
  const bps = formatBps(value);
  const magnitude = rounded.abs().div(100);
  const percent = `${magnitude.toFixed(magnitude.toDecimalPlaces(2).eq(magnitude) ? 2 : 3)}%`;
  return { bps, percent, sign: rounded.cmp(0) };
}

function ExecutionGap({ value }: { value: string }) {
  const { bps, percent, sign } = gapDisplay(value);
  return <dd><span className="mono">{bps}</span> · {sign === 0 ? 'In line with the close' : `${percent} ${sign > 0 ? 'worse' : 'better'}`}</dd>;
}

function PoolEvidence({ label, pool }: { label: string; pool: AvailableV2['actualPool'] }) {
  return <div>
    <dt>{label} pool{pool.dex ? ` · ${pool.dex}` : ''}</dt>
    <dd><CopyIdentifier name={`${label.toLowerCase()} pool address`} value={pool.poolAddress} /></dd>
    <dd><a className="explorer-link" href={`https://explorer.solana.com/address/${encodeURIComponent(pool.poolAddress)}`}>
      {label} pool on Explorer <Icon name="external-link" size={14} />
    </a></dd>
  </div>;
}

function outcomeSummary(comparison: AvailableV2): string {
  const altDex = comparison.peerPool.dex ?? `Pool ${shortenAddress(comparison.peerPool.poolAddress)}`;
  switch (comparison.actualVsAlternative) {
    case 'more_favorable':
      return `The executed pool's prior close was more favorable than ${altDex}`;
    case 'equal':
      return `The executed pool's prior close matched ${altDex}`;
    case 'less_favorable':
      return `${altDex}'s prior close was more favorable than the executed pool`;
  }
}

function alternativeStatusCopy(comparison: AvailableV2): string {
  switch (comparison.alternativeOutcome) {
    case 'only':
      return 'Only comparable alternative';
    case 'tie':
      return `${comparison.alternativesTiedAtBest} alternatives shared the best close`;
    case 'best':
      return `Most favorable of ${comparison.candidatesQualified} comparable alternatives`;
  }
}

function AvailableComparison({ comparison, signature }: { comparison: AvailableV2; signature: string }) {
  const { actualPool, peerPool } = comparison;
  const { bps, percent, sign } = gapDisplay(comparison.poolCloseDiffBps);
  const labels = useTokenLabels();
  const unit = `${tokenLabel(comparison.quoteMint, labels)} per ${tokenLabel(comparison.baseMint, labels)}`;
  return <>
    <p className="text-sm font-bold">{outcomeSummary(comparison)}</p>
    <p className="muted text-sm">
      {alternativeStatusCopy(comparison)} · {comparison.candidatesConsidered} candidates checked ·{' '}
      <span title={`${comparison.quoteMint} per ${comparison.baseMint}`}>{unit}</span>
    </p>
    {comparison.alternativesFailed > 0 && (
      <p className="status-warning text-sm" role="status">
        Some alternative pool data could not be loaded ({comparison.alternativesFailed} of {comparison.candidatesConsidered}).
      </p>
    )}
    <dl className="price-metrics pool-comparison-prices">
      <div><dt>Your fill price</dt><dd className="mono">{formatDecimal(comparison.executedPrice)}</dd><dd className="metric-unit">{unit}</dd></div>
      <div><dt>Executed pool prior close</dt><dd className="mono">{formatDecimal(actualPool.close)}</dd><ExecutionGap value={comparison.gapVsActualBps} /></div>
      <div><dt>Best alternative prior close</dt><dd className="mono">{formatDecimal(peerPool.close)}</dd><ExecutionGap value={comparison.gapVsPeerBps} /></div>
    </dl>
    <dl className="pool-comparison-context">
      <div><dt>Pool close difference</dt><dd><span className="mono">{bps}</span> · {sign === 0
        ? 'The pools closed in line with each other'
        : `This pool closed ${percent} ${sign > 0 ? 'higher' : 'lower'} than the alternative pool`}</dd></div>
      <div><dt>Shared reference close time</dt><dd><time className="mono" dateTime={comparison.referenceAt}>{formatUtc(comparison.referenceAt)}</time></dd></div>
    </dl>
    <dl className="evidence-data pool-comparison-evidence">
      <PoolEvidence label="Executed" pool={actualPool} />
      <PoolEvidence label="Alternative" pool={peerPool} />
    </dl>
    <div className="pool-comparison-links">
      <a className="explorer-link" href={`https://explorer.solana.com/tx/${encodeURIComponent(signature)}`} title={signature}>
        Trade signature on Explorer · <span className="mono">{shortenAddress(signature)}</span> <Icon name="external-link" size={14} />
      </a>
      <Attribution />
    </div>
    <p className="muted text-sm">{DISCLAIMER}</p>
  </>;
}

function Methodology({ comparison }: { comparison?: AvailableV2 }) {
  const labels = useTokenLabels();
  function executionFormula(execution: string, close: string) {
    return comparison?.direction === 'buy_base' ? `(${execution} ÷ ${close} − 1) × 10,000` : `(1 − ${execution} ÷ ${close}) × 10,000`;
  }
  return <details className="methodology">
    <summary><Icon name="help" size={18} /> How this comparison works <Icon name="chevron-down" size={18} className="disclosure-icon" /></summary>
    <div className="methodology-body">
      {comparison && <>
        <p>Trade direction: <strong>{comparison.direction === 'buy_base' ? 'Buying' : 'Selling'} {tokenLabel(comparison.baseMint, labels)}</strong>. Formula inputs use full price precision.</p>
        <dl className="pool-comparison-context">
          <div><dt>Execution gap vs executed pool</dt><dd className="mono">{executionFormula(comparison.executedPrice, comparison.actualPool.close)} = {formatBps(comparison.gapVsActualBps)}</dd></div>
          <div><dt>Execution gap vs best alternative</dt><dd className="mono">{executionFormula(comparison.executedPrice, comparison.peerPool.close)} = {formatBps(comparison.gapVsPeerBps)}</dd></div>
          <div><dt>Pool close difference</dt><dd className="mono">({comparison.actualPool.close} ÷ {comparison.peerPool.close} − 1) × 10,000 = {formatBps(comparison.poolCloseDiffBps)}</dd></div>
        </dl>
        <p>Shared candle interval: <span className="mono">{formatCandleInterval(comparison.referenceAt)}</span></p>
      </>}
      <p>From the provider’s current pool list for the base token, this checks up to three eligible alternative pools with the exact same token mints, excluding this pool, and selects the most favorable closing price at the exact benchmark minute.</p>
      <p className="muted">{DISCLAIMER}</p>
    </div>
  </details>;
}

export type PoolComparisonControl = { state: ComparisonState; onCompare: () => void };

export function PoolComparisonSection({
  state,
  onCompare,
  onRefresh,
  trade,
  defaultExpanded = true,
}: PoolComparisonControl & { trade: PoolTrade; onRefresh: () => void; defaultExpanded?: boolean }) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const comparison = state.status === 'success' ? state.data.comparison : undefined;
  const available = comparison?.status === 'available' ? comparison : undefined;
  const unavailable = comparison?.status === 'unavailable' ? comparison : undefined;
  const pending = state.status === 'queued' || state.status === 'loading';

  function compare() {
    heading.current?.focus();
    onCompare();
  }

  return <section className="comparison-card pool-comparison" aria-labelledby={headingId}>
    <h2 id={headingId} ref={heading} tabIndex={-1}>{available ? 'Same-pair comparison · best alternative' : 'Same-pair comparison'}</h2>
    {(state.status === 'idle' || pending) && <div className="pool-comparison-action">
      <button className="button button-secondary" type="button" disabled={pending} onClick={compare}>Compare with another pool of the same pair</button>
      <p className="muted text-sm">Checks up to three other pools trading this exact pair at the same minute.</p>
    </div>}
    <p className={pending || unavailable ? 'text-sm' : 'sr-only'} role="status" aria-live="polite" aria-atomic="true">{pending ? 'Comparing pools…'
      : available ? 'Same-pair comparison ready.' : unavailable ? unavailableNotice[unavailable.reason] : ''}</p>
    {available && (
      <details className="mobile-price-disclosure" open={defaultExpanded || undefined}>
        <summary className="mobile-price-summary">{outcomeSummary(available)}</summary>
        <div className="mobile-price-body">
          <AvailableComparison comparison={available} signature={trade.signature} />
        </div>
      </details>
    )}
    {unavailable && <p className="muted text-sm">{DISCLAIMER}</p>}
    {unavailable?.reason === 'PEER_DATA_UNAVAILABLE' && <div><button className="button button-secondary" type="button" onClick={compare}>Try again</button></div>}
    {state.status === 'error' && <StatusBanner state="error" error={state.error} onRetry={compare} onRefresh={onRefresh} />}
    {comparison && <Methodology comparison={available} />}
  </section>;
}

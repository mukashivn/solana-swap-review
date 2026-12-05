import { useId, useRef } from 'react';
import { Attribution } from '../../../components/Attribution';
import { Icon } from '../../../components/Icons';
import type { components } from '../../../lib/api/schema';
import type { ComparisonState } from '../hooks/useWalletReview';
import type { PoolTrade } from '../types';
import { shortenAddress } from '../utils/address';
import { formatBps, formatCandleInterval, formatDecimal, formatUtc, roundDisplayGap } from '../utils/formatting';
import { tokenLabel } from '../utils/tokenMetadata';
import { CopyIdentifier } from './CopyIdentifier';
import { StatusBanner } from './StatusBanner';

type Available = components['schemas']['AvailablePoolComparison'];
type UnavailableReason = components['schemas']['UnavailablePoolComparison']['reason'];

const unavailableNotice: Record<UnavailableReason, string> = {
  PRIMARY_UNAVAILABLE: 'No usable prior close on the actual pool.',
  NO_PEER_POOL: 'No other pool with this exact pair was found in the checked candidates.',
  NO_ALIGNED_PEER_CANDLE: 'No peer candle at the same minute.',
  PEER_DATA_UNAVAILABLE: 'Peer market data temporarily unavailable.',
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

function PoolEvidence({ label, pool }: { label: 'Actual' | 'Peer'; pool: Available['actualPool'] }) {
  return <div>
    <dt>{label} pool{pool.dex ? ` · ${pool.dex}` : ''}</dt>
    <dd><CopyIdentifier name={`${label.toLowerCase()} pool address`} value={pool.poolAddress} /></dd>
    <dd><a className="explorer-link" href={`https://explorer.solana.com/address/${encodeURIComponent(pool.poolAddress)}`}>
      {label} pool on Explorer <Icon name="external-link" size={14} />
    </a></dd>
  </div>;
}

function AvailableComparison({ comparison, signature }: { comparison: Available; signature: string }) {
  const { actualPool, peerPool } = comparison;
  const { bps, percent, sign } = gapDisplay(comparison.poolCloseDiffBps);
  return <>
    <p className="muted text-sm" title={`${comparison.quoteMint} per ${comparison.baseMint}`}>
      {tokenLabel(comparison.quoteMint)} per {tokenLabel(comparison.baseMint)}
    </p>
    <dl className="price-metrics pool-comparison-prices">
      <div><dt>Your execution price</dt><dd className="mono">{formatDecimal(comparison.executedPrice)}</dd></div>
      <div><dt>This pool’s prior close</dt><dd className="mono">{formatDecimal(actualPool.close)}</dd><ExecutionGap value={comparison.gapVsActualBps} /></div>
      <div><dt>Peer pool prior close</dt><dd className="mono">{formatDecimal(peerPool.close)}</dd><ExecutionGap value={comparison.gapVsPeerBps} /></div>
    </dl>
    <dl className="pool-comparison-context">
      <div><dt>Pool close difference</dt><dd><span className="mono">{bps}</span> · {sign === 0
        ? 'The pools closed in line with each other'
        : `This pool closed ${percent} ${sign > 0 ? 'higher' : 'lower'} than the peer pool`}</dd></div>
      <div><dt>Shared reference close time</dt><dd><time className="mono" dateTime={comparison.referenceAt}>{formatUtc(comparison.referenceAt)}</time></dd></div>
    </dl>
    <dl className="evidence-data pool-comparison-evidence">
      <PoolEvidence label="Actual" pool={actualPool} />
      <PoolEvidence label="Peer" pool={peerPool} />
    </dl>
    <div className="pool-comparison-links">
      <a className="explorer-link" href={`https://explorer.solana.com/tx/${encodeURIComponent(signature)}`} title={signature}>
        Trade signature on Explorer · <span className="mono">{shortenAddress(signature)}</span> <Icon name="external-link" size={14} />
      </a>
      <Attribution />
    </div>
  </>;
}

function Methodology({ comparison }: { comparison?: Available }) {
  function executionFormula(execution: string, close: string) {
    return comparison?.direction === 'buy_base' ? `(${execution} ÷ ${close} − 1) × 10,000` : `(1 − ${execution} ÷ ${close}) × 10,000`;
  }
  return <details className="methodology">
    <summary><Icon name="help" size={18} /> How this comparison works <Icon name="chevron-down" size={18} className="disclosure-icon" /></summary>
    <div className="methodology-body">
      {comparison && <>
        <p>Trade direction: <strong>{comparison.direction === 'buy_base' ? 'Buying' : 'Selling'} {tokenLabel(comparison.baseMint)}</strong>. Formula inputs use full price precision.</p>
        <dl className="pool-comparison-context">
          <div><dt>Execution gap vs this pool</dt><dd className="mono">{executionFormula(comparison.executedPrice, comparison.actualPool.close)} = {formatBps(comparison.gapVsActualBps)}</dd></div>
          <div><dt>Execution gap vs peer pool</dt><dd className="mono">{executionFormula(comparison.executedPrice, comparison.peerPool.close)} = {formatBps(comparison.gapVsPeerBps)}</dd></div>
          <div><dt>Pool close difference</dt><dd className="mono">({comparison.actualPool.close} ÷ {comparison.peerPool.close} − 1) × 10,000 = {formatBps(comparison.poolCloseDiffBps)}</dd></div>
        </dl>
        <p>Shared candle interval: <span className="mono">{formatCandleInterval(comparison.referenceAt)}</span></p>
      </>}
      <p>From the provider’s current pool list for the base token, this checks up to two eligible pools with the exact same token mints, excluding this pool. Where the creation time is known, a candidate must have existed by the start of the reference interval. We use the first qualifying pool in provider order: it needs a positive close and volume in the same one-minute interval as this pool’s reference, measured in the same base and quote order. That interval closed at or before the trade.</p>
      <p className="muted">One peer pool is a historical sample. It does not show a price you could have received, a cause, a loss, or the best venue. Provider order reflects current listings, not historical liquidity.</p>
    </div>
  </details>;
}

export type PoolComparisonControl = { state: ComparisonState; onCompare: () => void };

export function PoolComparisonSection({ state, onCompare, onRefresh, trade }: PoolComparisonControl & { trade: PoolTrade; onRefresh: () => void }) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const comparison = state.status === 'success' ? state.data.comparison : undefined;
  const available = comparison?.status === 'available' ? comparison : undefined;
  const unavailable = comparison?.status === 'unavailable' ? comparison : undefined;
  const pending = state.status === 'queued' || state.status === 'loading';

  function compare() {
    // Keep keyboard focus in this section when the initiating button disables or disappears.
    heading.current?.focus();
    onCompare();
  }

  return <section className="comparison-card pool-comparison" aria-labelledby={headingId}>
    <h2 id={headingId} ref={heading} tabIndex={-1}>{available ? 'Same-pair comparison · one peer pool' : 'Same-pair comparison'}</h2>
    {(state.status === 'idle' || pending) && <div className="pool-comparison-action">
      <button className="button button-secondary" type="button" disabled={pending} onClick={compare}>Compare with another pool of the same pair</button>
      <p className="muted text-sm">Checks up to two other pools trading this exact pair at the same minute.</p>
    </div>}
    <p className={pending || unavailable ? 'text-sm' : 'sr-only'} role="status" aria-live="polite" aria-atomic="true">{pending ? 'Comparing pools…'
      : available ? 'Same-pair comparison ready.' : unavailable ? unavailableNotice[unavailable.reason] : ''}</p>
    {available && <AvailableComparison comparison={available} signature={trade.signature} />}
    {unavailable?.reason === 'PEER_DATA_UNAVAILABLE' && <div><button className="button button-secondary" type="button" onClick={compare}>Try again</button></div>}
    {state.status === 'error' && <StatusBanner state="error" error={state.error} onRetry={compare} onRefresh={onRefresh} />}
    {comparison && <Methodology comparison={available} />}
  </section>;
}

import { Attribution } from '../../../components/Attribution';
import { Icon } from '../../../components/Icons';
import type { PairComparisonResult } from '../../../lib/api/client';
import { shortenAddress } from '../../wallet-review/utils/address';
import { CopyIdentifier } from '../../wallet-review/components/CopyIdentifier';
import { useTokenLabels } from '../../wallet-review/components/TokenName';
import { formatTokenOption, toTokenOption, tokenShortName } from '../tokens';
import {
  coverageCopy,
  DISCLAIMER_COPY,
  directionSourceCopy,
  formatUtcMinute,
  formatUtcWindowRange,
  FREQUENCY_HEADING,
  gapCopy,
  hasRuntimeExclusions,
  HISTORICAL_CLOSE_NOTE,
  MAGNITUDE_HEADING,
  SINGLE_CLOSE_HEADING,
  TIED_HIGHEST_COPY,
  insufficientCopy,
  leaderCopy,
  NOT_COMPARED_HEADING,
  NOT_COMPARED_INTRO,
  notComparedReasonCopy,
  partialCopy,
  NO_POOLS_ACTION_COPY,
  NO_VERIFIED_ACTION_COPY,
  poolStatusCopy,
  searchedScopeCopy,
  tieMinutesCopy,
  unavailableSidesCopy,
} from '../utils/compareCopy';

export function CompareResults({ result }: { result: PairComparisonResult }) {
  const labels = useTokenLabels();
  const sellLabel = formatTokenOption(toTokenOption(result.sellMint), labels);
  const buyLabel = formatTokenOption(toTokenOption(result.buyMint), labels);
  const windowLabel = result.requestedMinutes === 15 ? 'Last 15 min' : 'Last 1 hour';
  const isInsufficient = result.status === 'insufficient_data';
  const tokenName = (mint: string) => tokenShortName(mint, labels);
  const unit = `${tokenName(result.buyMint)} per 1 ${tokenName(result.sellMint)}`;
  const snapshot = result.latestSharedMinute;
  const single = result.singlePoolClose;
  const dexOf = (address: string) => result.pools.find((pool) => pool.poolAddress === address)?.dex ?? `Pool ${shortenAddress(address)}`;
  const highestCount = snapshot ? snapshot.pools.filter((pool) => pool.isHighest).length : 0;
  const unavailableNote = unavailableSidesCopy(result.discovery);
  const runtimeExclusions = hasRuntimeExclusions(result);

  return (
    <section className="compare-results" aria-label="Pool comparison results">
      <header className="compare-results-header">
        <div className="compare-pair-row">
          <span className="compare-pair-title">Sell {sellLabel} → Buy {buyLabel}</span>
          <span className="pill">{windowLabel}</span>
        </div>
        <p className="muted text-sm">
          Window <span className="mono">{formatUtcWindowRange(result.windowStart, result.windowEnd)}</span>
          {' · '}{searchedScopeCopy(result.discovery)}
          {' · '}Checked {result.poolsChecked} · Compared {result.poolsCompared}
          {result.poolsFailed > 0 && ` · Missing ${result.poolsFailed}`}
        </p>
      </header>

      {result.status === 'partial' && (
        <div className="status-banner status-problem" role="status">
          <Icon name="alert" size={18} />
          <div>
            <h2>{partialCopy(result.poolsFailed, result.pools.length - result.poolsCompared)}</h2>
            <p className="text-sm">Ranking below reflects only the {result.poolsCompared} pools with verified comparable data.</p>
          </div>
        </div>
      )}

      <article className={`comparison-card compare-headline-card${isInsufficient ? ' compare-insufficient' : ''}`}>
        <h1>{result.ranked ? leaderCopy(result) : insufficientCopy(result.insufficientReason, result.discovery)}</h1>
        {result.poolsChecked > 0 && (
          <p className="muted">{coverageCopy(result)}.</p>
        )}
        {result.insufficientReason === 'NO_POOLS' && <p className="muted text-sm">{NO_POOLS_ACTION_COPY}</p>}
        {result.insufficientReason === 'NO_VERIFIED_POOLS' && (
          <p className="muted text-sm">{runtimeExclusions ? 'See why matching pools were not ranked below.' : NO_VERIFIED_ACTION_COPY}</p>
        )}
        {unavailableNote && (
          <p className="muted text-sm" role="status">{unavailableNote}</p>
        )}
        {result.ranked && result.tieMinutes > 0 && (
          <p className="muted text-sm">{tieMinutesCopy(result.tieMinutes)} (no lead credit awarded).</p>
        )}
      </article>

      {result.pools.length > 0 && (
        <div className="comparison-card compare-pool-list">
          {result.ranked ? (
            <h2 className="text-sm">{FREQUENCY_HEADING}</h2>
          ) : (
            <p className="muted text-sm">Checked pools for this pair (unranked):</p>
          )}
          <ul className="compare-pools-ul" role="list">
            {result.pools.map((pool) => (
              <li
                key={pool.poolAddress}
                className={`compare-pool-card${pool.rank === 1 ? ' compare-pool-leader' : ''}`}
              >
                <div className="compare-pool-identity">
                  {pool.rank !== null && <span className="pill rank-badge">#{pool.rank}</span>}
                  <div>
                    <p className="compare-pool-dex">{pool.dex ?? 'Unnamed DEX'}</p>
                    <CopyIdentifier name={`${pool.dex ?? 'pool'} address`} value={pool.poolAddress} />
                  </div>
                </div>
                <div className="compare-pool-metrics">
                  <span className={`mono compare-pool-status${pool.rank === 1 ? ' tone-better' : ''}`}>
                    {poolStatusCopy(pool)}
                  </span>
                  <span className="muted text-sm">{pool.minutesWithData} valid candles</span>
                  {pool.directionSource && (
                    <span className="muted text-sm">{directionSourceCopy(pool.directionSource)}</span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {snapshot && (
        <div className="comparison-card compare-magnitude" aria-label={MAGNITUDE_HEADING}>
          <h2 className="text-sm">{MAGNITUDE_HEADING}</h2>
          <p className="muted text-sm">
            Closed minute <span className="mono">{formatUtcMinute(snapshot.closedAt)}</span> · {unit}
          </p>
          {highestCount > 1 && <p className="text-sm">{TIED_HIGHEST_COPY}</p>}
          <ul className="compare-pools-ul" role="list">
            {snapshot.pools.map((pool) => (
              <li key={pool.poolAddress} className="compare-pool-card">
                <p className="compare-pool-dex">{dexOf(pool.poolAddress)}</p>
                <div className="compare-pool-metrics">
                  <span className="mono">{pool.close}</span>
                  <span className={`text-sm${pool.isHighest ? ' tone-better' : ' muted'}`}>
                    {pool.isHighest ? 'Highest' : gapCopy(pool.gapFromHighest)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
          <p className="muted text-sm">{HISTORICAL_CLOSE_NOTE}</p>
        </div>
      )}

      {single && !snapshot && (
        <div className="comparison-card compare-magnitude">
          <h2 className="text-sm">{SINGLE_CLOSE_HEADING}</h2>
          <p className="muted text-sm">
            {dexOf(single.poolAddress)} · <span className="mono">{formatUtcMinute(single.closedAt)}</span> · {unit}
          </p>
          <p className="mono">{single.close}</p>
          <p className="muted text-sm">{HISTORICAL_CLOSE_NOTE}</p>
        </div>
      )}

      {result.notCompared.length > 0 && (
        <div className="comparison-card compare-not-compared">
          <h2 className="text-sm">{NOT_COMPARED_HEADING} ({result.notCompared.length})</h2>
          <p className="muted text-sm">
            {runtimeExclusions ? 'These pools match the pair but were left out of the ranking for the reasons below.' : NOT_COMPARED_INTRO}
          </p>
          <ul className="compare-pools-ul" role="list">
            {result.notCompared.map((pool) => (
              <li key={pool.poolAddress} className="compare-pool-card">
                <div className="compare-pool-identity">
                  <div>
                    <p className="compare-pool-dex">{pool.dex ?? 'Unnamed DEX'}</p>
                    <CopyIdentifier name={`${pool.dex ?? 'pool'} address`} value={pool.poolAddress} />
                  </div>
                </div>
                <div className="compare-pool-metrics">
                  <span className="muted text-sm">{notComparedReasonCopy(pool.reason, result.requestedMinutes)}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <footer className="compare-footer">
        <p className="muted text-sm">{DISCLAIMER_COPY}</p>
        <Attribution />
      </footer>
    </section>
  );
}

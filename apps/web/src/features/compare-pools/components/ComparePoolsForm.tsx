import { useId } from 'react';
import type { FormEvent } from 'react';
import { Icon } from '../../../components/Icons';
import { useTokenLabels } from '../../wallet-review/components/TokenName';
import { formatTokenOption, type TokenOption } from '../tokens';
import { hasVerifiedPools } from '../verifiedPairs';
import { TokenPicker } from './TokenPicker';

type Props = {
  sell: TokenOption | null;
  buy: TokenOption | null;
  windowMinutes: 15 | 60;
  loading: boolean;
  runtimePoolDirection?: boolean;
  canCollapse?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  onSellChange: (next: TokenOption | null) => void;
  onBuyChange: (next: TokenOption | null) => void;
  onSwapDirection: () => void;
  onWindowChange: (next: 15 | 60) => void;
  onSubmit: () => void;
};

export function ComparePoolsForm({
  sell,
  buy,
  windowMinutes,
  loading,
  runtimePoolDirection = false,
  canCollapse,
  collapsed,
  onToggleCollapse,
  onSellChange,
  onBuyChange,
  onSwapDirection,
  onWindowChange,
  onSubmit,
}: Props) {
  const labels = useTokenLabels();
  const headingId = useId();
  const identical = Boolean(sell && buy && sell.mint === buy.mint);
  const incomplete = !sell || !buy;
  const canSubmit = !incomplete && !identical;
  const pairSupport = !canSubmit
    ? null
    : runtimePoolDirection
      ? 'Pools may be checked against recent swaps.'
      : hasVerifiedPools(sell.mint, buy.mint)
        ? 'Verified pools on file for this pair (recorded evidence, not a live availability check).'
        : 'No verified pools on file for this pair. Pools may be found but cannot be ranked yet.';

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canSubmit) onSubmit();
  }

  return (
    <aside className="compare-form-card" aria-labelledby={headingId}>
      <div className="compare-form-header">
        <div>
          <h2 id={headingId}>Pair &amp; direction</h2>
          <p className="muted text-sm">Compare historical prices across Solana pools for this exact pair.</p>
        </div>
        {canCollapse && onToggleCollapse && (
          <button
            type="button"
            className="button button-secondary mobile-edit-toggle"
            aria-expanded={!collapsed}
            onClick={onToggleCollapse}
          >
            {collapsed ? 'Edit comparison' : 'Hide editor'}
          </button>
        )}
      </div>

      {collapsed && sell && buy ? (
        <div className="collapsed-summary text-sm">
          <span>Sell {formatTokenOption(sell, labels)} → Buy {formatTokenOption(buy, labels)}</span>
          <span className="pill">{windowMinutes === 15 ? 'Last 15 min' : 'Last 1 hour'}</span>
        </div>
      ) : (
        <form className="compare-form-body" onSubmit={handleSubmit} noValidate>
          <TokenPicker label="Sell" value={sell} onChange={onSellChange} />
          <div className="swap-direction-row">
            <button
              type="button"
              className="button button-secondary swap-direction-button"
              onClick={onSwapDirection}
            >
              <Icon name="swap-vert" size={18} /> Swap direction
            </button>
          </div>
          <TokenPicker label="Buy" value={buy} onChange={onBuyChange} />

          <div className="window-selector" role="group" aria-label="Time window">
            <span className="picker-legend">Time window</span>
            <div className="window-buttons">
              {([
                [15, 'Last 15 min'],
                [60, 'Last 1 hour'],
              ] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={windowMinutes === value}
                  className={`button ${windowMinutes === value ? 'button-secondary window-active' : 'button-secondary'}`}
                  onClick={() => onWindowChange(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {pairSupport !== null && (
            <p className="muted text-sm compare-pair-support" role="note">
              {pairSupport}
            </p>
          )}

          {identical && (
            <p className="field-error" role="alert">
              <Icon name="alert" size={16} /> Sell and buy tokens must be different.
            </p>
          )}

          <button type="submit" className="button button-primary compare-submit" disabled={!canSubmit}>
            Compare pools
          </button>
        </form>
      )}
    </aside>
  );
}

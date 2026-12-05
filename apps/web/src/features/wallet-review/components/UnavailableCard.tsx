import { Icon } from '../../../components/Icons';
import type { PoolTrade, UnavailableAnalysis } from '../types';
import { formatUtc } from '../utils/formatting';

export const unavailableReasons = {
  NO_POOL: 'This trade has no pool identifier, so its prior pool close could not be looked up.',
  UNSUPPORTED_PAIR: 'The trade’s token pair or the pool candle’s price orientation could not be verified.',
  NO_RECENT_PRE_TRADE_CANDLE: 'No qualifying one-minute pool candle closed within 300 seconds before this trade.',
  MARKET_DATA_UNAVAILABLE: 'Pool market data is temporarily unavailable. The trade details below can still be verified on-chain.',
} satisfies Record<UnavailableAnalysis['reason'], string>;

export function UnavailableCard({ trade, reason }: { trade: PoolTrade; reason: UnavailableAnalysis['reason'] }) {
  return (
    <section className="comparison-card" aria-labelledby="unavailable-title">
      <div className="unavailable-message">
        <Icon name="help" />
        <div><h2 id="unavailable-title">Reference price unavailable</h2><p>{unavailableReasons[reason]}</p></div>
      </div>
      <dl className="price-metrics"><div><dt>Prior pool close</dt><dd className="mono">—</dd></div></dl>
      <p className="unavailable-fill"><strong>Fill time:</strong> <time className="mono" dateTime={trade.occurredAt}>{formatUtc(trade.occurredAt)}</time></p>
    </section>
  );
}

import { Attribution } from '../../../components/Attribution';
import { Icon } from '../../../components/Icons';
import type { PoolTrade } from '../types';
import { CopyIdentifier } from './CopyIdentifier';
import { describeToken } from '../utils/tokenMetadata';
import { useTokenLabels } from './TokenName';

export function ProvenancePanel({ trade }: { trade: PoolTrade }) {
  const labels = useTokenLabels();
  const tokens = [{ label: 'Input token', mint: trade.tokenIn.mint }, { label: 'Output token', mint: trade.tokenOut.mint }];
  return (
    <section className="provenance" aria-labelledby="provenance-title">
      <div className="provenance-heading">
        <h2 id="provenance-title"><Icon name="receipt" /> On-chain evidence</h2>
        <a className="explorer-link" href={`https://explorer.solana.com/tx/${encodeURIComponent(trade.signature)}`}>
          View on Solana Explorer <Icon name="external-link" size={15} />
        </a>
      </div>
      <dl className="evidence-data">
        <div><dt>Transaction signature</dt><dd><CopyIdentifier name="transaction signature" value={trade.signature} /></dd></div>
        {trade.poolAddress && <div><dt>Pool identifier</dt><dd><CopyIdentifier name="pool identifier" value={trade.poolAddress} /></dd></div>}
        {trade.dex && <div><dt>DEX</dt><dd><span className="pill">{trade.dex}</span></dd></div>}
        {tokens.map(({ label, mint }) => {
          const display = describeToken(mint, labels);
          return (
            <div key={label}><dt>{label}</dt><dd>
              {display.kind === 'curated' ? display.text : <>
                {display.kind === 'provider' && <><span className="token-provider" title={display.title}>{display.text}</span>{' '}</>}
                <CopyIdentifier name={`${label.toLowerCase()} mint`} value={mint} />
              </>}
            </dd></div>
          );
        })}
      </dl>
      <Attribution />
    </section>
  );
}

import { createContext, useContext } from 'react';
import { describeToken, NO_LABELS, type ProviderLabels } from '../utils/tokenMetadata';

const TokenLabelsContext = createContext<ProviderLabels>(NO_LABELS);
export const TokenLabelsProvider = TokenLabelsContext.Provider;
export const useTokenLabels = () => useContext(TokenLabelsContext);

/**
 * Curated and unknown tokens render as plain text. A provider-supplied name is visibly marked as
 * unverified and always keeps the shortened mint beside it (display only; never used for matching).
 */
export function TokenName({ mint }: { mint: string }) {
  const display = describeToken(mint, useTokenLabels());
  if (display.kind !== 'provider') return <>{display.text}</>;
  return (
    <span className="token-provider" title={display.title}>
      {display.text}<span className="sr-only"> (provider-supplied name, not verified)</span>
    </span>
  );
}

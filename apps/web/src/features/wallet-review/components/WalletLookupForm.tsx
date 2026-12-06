import { useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Icon } from '../../../components/Icons';
import { getExampleWallet, isSolanaAddress } from '../utils/address';

type Props = {
  onLookup: (address: string) => void;
  initialAddress?: string;
  serverError?: boolean;
  autoFocus?: boolean;
};

export function WalletLookupForm({ onLookup, initialAddress = '', serverError, autoFocus }: Props) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [address, setAddress] = useState(initialAddress);
  const [edited, setEdited] = useState(false);
  const [localError, setLocalError] = useState('');
  const error = localError || (serverError && !edited ? 'The wallet address could not be accepted. Check it and try again.' : '');
  const example = getExampleWallet(import.meta.env.VITE_EXAMPLE_WALLET_ADDRESS);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isSolanaAddress(address)) {
      setLocalError(address ? 'Invalid wallet address. Enter a 32-byte Base58 Solana address without spaces.' : 'Enter a public Solana wallet address.');
      input.current?.focus();
      return;
    }
    onLookup(address);
  }

  return (
    <section className="lookup-card" aria-labelledby={`${id}-heading`}>
      <div className="lookup-mark"><Icon name="candlestick" size={26} /></div>
      <h1 id={`${id}-heading`}>Review recent Solana pool trades</h1>
      <p className="lookup-intro">Paste a public wallet address to inspect recent pool trades and compare their execution prices with historical pool prices.</p>
      <form onSubmit={submit} noValidate>
        <label htmlFor={id}>Public wallet address</label>
        <div className="address-field">
          <Icon name="wallet" />
          <input id={id} ref={input} autoFocus={autoFocus} type="text" value={address} autoComplete="off"
            autoCapitalize="none" spellCheck={false} placeholder="Enter a Solana wallet address"
            aria-invalid={!!error} aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`}
            onChange={(event) => { setAddress(event.target.value); setEdited(true); setLocalError(''); }} />
        </div>
        <p id={`${id}-hint`} className="muted address-hint">7-day lookback · No wallet connection required</p>
        {error && <p id={`${id}-error`} className="field-error" role="alert"><Icon name="alert" size={16} /> {error}</p>}
        <div className="lookup-actions">
          <button className="button button-primary" type="submit"><Icon name="search" size={18} /> Analyze wallet</button>
          {example && <button className="button button-secondary" type="button" onClick={() => onLookup(example)}>Try example wallet</button>}
        </div>
      </form>
      <p className="lookup-note"><Icon name="info" size={17} /> Each selected swap is compared with the prior eligible one-minute close from the same pool.</p>
    </section>
  );
}

import { useState } from 'react';
import { Icon } from '../../../components/Icons';
import { shortenAddress } from '../utils/address';

export function CopyIdentifier({ name, value }: { name: string; value: string }) {
  const [message, setMessage] = useState('');
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setMessage(`Copied ${name}.`);
    } catch {
      setCopied(false);
      setMessage(`Could not copy ${name}.`);
    }
  }

  return (
    <span className="identifier">
      <span className="mono" title={value}>{shortenAddress(value)}</span>
      <button className="copy-button" type="button" aria-label={`Copy ${name}`} onClick={() => void copy()}>
        <Icon name={copied ? 'check' : 'copy'} size={16} />
      </button>
      <span className="copy-feedback" role="status">{message}</span>
    </span>
  );
}

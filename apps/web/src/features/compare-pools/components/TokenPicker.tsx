import { useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { isSolanaAddress, shortenAddress } from '../../wallet-review/utils/address';
import { useTokenLabels } from '../../wallet-review/components/TokenName';
import { formatTokenOption, PRESET_TOKENS, toTokenOption, type TokenOption } from '../tokens';

type Props = {
  label: string;
  value: TokenOption | null;
  onChange: (next: TokenOption | null) => void;
};

export function TokenPicker({ label, value, onChange }: Props) {
  const id = useId();
  const labels = useTokenLabels();
  const [draft, setDraft] = useState('');
  const [pasteError, setPasteError] = useState('');
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const selectedPresetIndex = value ? PRESET_TOKENS.findIndex((token) => token.mint === value.mint) : -1;

  function handleOptionKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number | undefined;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        next = (index + 1) % PRESET_TOKENS.length;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        next = (index - 1 + PRESET_TOKENS.length) % PRESET_TOKENS.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = PRESET_TOKENS.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const target = PRESET_TOKENS[next];
    if (!target) return;
    optionRefs.current[next]?.focus();
    setDraft('');
    setPasteError('');
    onChange(target);
  }

  function applyDraft(raw: string) {
    setDraft(raw);
    const trimmed = raw.trim();
    if (!trimmed) {
      setPasteError('');
      return;
    }
    if (!isSolanaAddress(trimmed)) {
      setPasteError('Invalid Solana token mint. Enter a 32-byte Base58 address.');
      return;
    }
    setPasteError('');
    onChange(toTokenOption(trimmed));
  }

  return (
    <fieldset className="token-picker">
      <legend id={`${id}-label`} className="picker-legend">{label}</legend>
      <div className="picker-selected" aria-live="polite">
        {value ? (
          <span className="pill picker-chip" title={value.mint}>
            {formatTokenOption(value, labels)}
          </span>
        ) : (
          <span className="muted text-sm">None selected</span>
        )}
      </div>
      <div
        role="listbox"
        aria-labelledby={`${id}-label`}
        aria-orientation="horizontal"
        className="preset-listbox"
      >
        {PRESET_TOKENS.map((preset, index) => {
          const selected = value?.mint === preset.mint;
          const focusable = selected || (selectedPresetIndex === -1 && index === 0);
          return (
            <button
              key={preset.mint}
              ref={(el) => { optionRefs.current[index] = el; }}
              type="button"
              role="option"
              aria-selected={selected}
              tabIndex={focusable ? 0 : -1}
              className={`preset-option${selected ? ' preset-selected' : ''}`}
              onClick={() => {
                setDraft('');
                setPasteError('');
                onChange(preset);
              }}
              onKeyDown={(event) => handleOptionKeyDown(event, index)}
              title={`${preset.label ?? 'Unknown token'} · ${shortenAddress(preset.mint)}`}
            >
              {preset.label}
            </button>
          );
        })}
      </div>
      <div className="paste-mint-field">
        <label htmlFor={`${id}-paste`} className="sr-only">{label} custom mint address</label>
        <input
          id={`${id}-paste`}
          type="text"
          className="mono"
          value={draft}
          placeholder={`Paste ${label.toLowerCase()} token mint`}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={!!pasteError}
          aria-describedby={pasteError ? `${id}-paste-error` : undefined}
          onChange={(event) => applyDraft(event.target.value)}
        />
        {pasteError && (
          <p id={`${id}-paste-error`} className="field-error" role="alert">
            {pasteError}
          </p>
        )}
      </div>
    </fieldset>
  );
}

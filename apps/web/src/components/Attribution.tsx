import { Icon } from './Icons';

export function Attribution({ className }: { className?: string }) {
  return (
    <a
      href="https://www.coingecko.com/en/api/"
      className={`inline-flex items-center gap-1 text-sm text-on-surface-variant underline underline-offset-4 hover:text-primary${className ? ` ${className}` : ''}`}
    >
      Powered by CoinGecko API <Icon name="external-link" size={14} />
    </a>
  );
}

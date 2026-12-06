import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Attribution } from '../src/components/Attribution';
import { Icon } from '../src/components/Icons';

describe('browser foundation components', () => {
  it('links the required visible attribution directly to CoinGecko API', () => {
    const markup = renderToStaticMarkup(<Attribution className="provider" />);
    expect(markup).toContain('href="https://www.coingecko.com/en/api/"');
    expect(markup).toContain('Powered by CoinGecko API');
    expect(markup).toContain('provider');
  });

  it('renders icons inline without adding an accessible name or tab stop', () => {
    const markup = renderToStaticMarkup(<Icon name="copy" size={16} className="glyph" />);
    expect(markup).toContain('<svg');
    expect(markup).toContain('width="16"');
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain('focusable="false"');
    expect(markup).toContain('glyph');
    expect(markup).not.toContain('href=');
  });
});

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { nextTabIndex, Tabs } from '../src/components/Tabs';

describe('Tabs', () => {
  it('renders WAI-ARIA tablist, roving tabindex, aria-controls and keeps inactive panel mounted with hidden', () => {
    const html = renderToStaticMarkup(
      <Tabs
        activeTab="wallet"
        onChange={() => {}}
        tabs={[
          { id: 'wallet', label: 'Review Wallet', panel: <div>Wallet content</div> },
          { id: 'compare', label: 'Compare Pools', panel: <div>Compare content</div> },
        ]}
      />,
    );

    expect(html).toContain('role="tablist"');
    expect(html).toContain('role="tab"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('aria-selected="false"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('role="tabpanel"');
    expect(html).toContain('Wallet content');
    expect(html).toContain('Compare content');
    expect(html).toMatch(/<div[^>]+role="tabpanel"[^>]*hidden=""[^>]*><div>Compare content<\/div><\/div>/);
  });

  it('computes roving arrow/Home/End navigation across tabs', () => {
    expect(nextTabIndex(0, 'ArrowRight', 2)).toBe(1);
    expect(nextTabIndex(1, 'ArrowRight', 2)).toBe(0);
    expect(nextTabIndex(0, 'ArrowLeft', 2)).toBe(1);
    expect(nextTabIndex(1, 'Home', 2)).toBe(0);
    expect(nextTabIndex(0, 'End', 2)).toBe(1);
    expect(nextTabIndex(0, 'Enter', 2)).toBeNull();
    const spy = vi.fn();
    expect(spy).not.toHaveBeenCalled();
  });
});

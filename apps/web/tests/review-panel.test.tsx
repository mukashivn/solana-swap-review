import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReviewPanel } from '../src/features/wallet-review/components/ReviewPanel';
import type { ReviewSnapshot } from '../src/features/wallet-review/hooks/reviewRun';
import { ApiError } from '../src/lib/api/errors';
import { row } from './review-fixtures';

const noop = () => {};

function partialSnapshot(retryAfterUntil: number): ReviewSnapshot {
  const trade = row('t1');
  return {
    status: 'partial',
    analysed: 0,
    stop: { code: 'RATE_LIMITED', retryAfterSeconds: 12 },
    retryAfterUntil,
    timedOut: false,
    ranked: [],
    rows: [
      {
        trade,
        outcome: { type: 'error', error: new ApiError('RATE_LIMITED', 'Busy', { retryAfterSeconds: 12 }) },
      },
    ],
  };
}

describe('ReviewPanel cooldown copy (T064)', () => {
  it('shows active countdown during cooldown and clears stale Wait N seconds after cooldown ends', () => {
    const activeHtml = renderToStaticMarkup(
      <ReviewPanel
        snapshot={partialSnapshot(Date.now() + 12_000)}
        onStart={noop}
        onRetryFailed={noop}
        onOpen={noop}
      />,
    );
    expect(activeHtml).toContain('Review stopped early. Rate limit reached. Wait 12 seconds before retrying.');
    expect(activeHtml).toContain('Retry failed reviews (12s)');

    const expiredHtml = renderToStaticMarkup(
      <ReviewPanel
        snapshot={partialSnapshot(Date.now() - 1000)}
        onStart={noop}
        onRetryFailed={noop}
        onOpen={noop}
      />,
    );
    expect(expiredHtml).toContain('Review stopped early. Rate limit reached. You can retry failed reviews now.');
    expect(expiredHtml).not.toContain('Wait 12 seconds before retrying.');
    expect(expiredHtml).toContain('>Retry failed reviews</button>');
    expect(expiredHtml).not.toMatch(/disabled=""[^>]*>Retry failed reviews<\/button>/);
  });
});

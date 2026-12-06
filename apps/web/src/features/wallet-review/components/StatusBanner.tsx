import { Icon } from '../../../components/Icons';
import type { IconName } from '../../../components/Icons';
import type { ApiError } from '../../../lib/api/errors';

type Props =
  | { state: 'loading'; context: 'lookup' | 'detail' }
  | { state: 'empty' }
  | {
      state: 'error';
      error: ApiError;
      onRetry: () => void;
      onRefresh?: () => void;
      allowOfflineRetry?: boolean;
      retryDisabled?: boolean;
      retryWaitSeconds?: number;
      /** Compare Pools reads pool search results, not a wallet's trade list. */
      context?: 'pool-search';
    };

export function StatusBanner(props: Props) {
  if (props.state === 'loading') {
    return (
      <div className="status-banner loading-state" role="status">
        <p><Icon name="hourglass" size={18} /> {props.context === 'lookup' ? 'Loading recent pool trades…' : 'Checking the prior pool close…'}</p>
        <div className="skeleton-stack" aria-hidden="true"><span /><span /><span /></div>
      </div>
    );
  }
  if (props.state === 'empty') {
    return <div className="status-banner"><Icon name="receipt" /><div><h2>No recent pool trades</h2><p>No pool trades were indexed for this wallet in the past 7 days.</p></div></div>;
  }

  const { error, onRetry, onRefresh } = props;
  let title = 'Request failed';
  let message = 'Something went wrong. Try again.';
  let icon: IconName = 'alert';
  let action: { label: string; run: () => void } | undefined = { label: 'Retry', run: onRetry };
  switch (error.code) {
    case 'TRADE_NOT_FOUND':
      title = 'Trade no longer available'; message = 'This trade is no longer in the wallet’s recent trade list.';
      action = onRefresh ? { label: 'Refresh trade list', run: onRefresh } : undefined;
      break;
    case 'SERVICE_UNAVAILABLE':
      title = 'Live analysis is currently offline'; message = 'Live Solana trade data is not available right now. Check back later.';
      icon = 'cloud-off';
      if (!props.allowOfflineRetry) action = undefined;
      break;
    case 'RATE_LIMITED':
    case 'UPSTREAM_THROTTLED': {
      const hasManagedCooldown = props.retryWaitSeconds !== undefined || props.retryDisabled !== undefined;
      const seconds = props.retryWaitSeconds !== undefined
        ? props.retryWaitSeconds
        : hasManagedCooldown
          ? 0
          : error.retryAfterSeconds;
      title = error.code === 'RATE_LIMITED' ? 'Rate limit reached' : 'Data provider is busy';
      message = seconds && seconds > 0
        ? `Wait ${seconds} ${seconds === 1 ? 'second' : 'seconds'} before retrying.`
        : hasManagedCooldown
          ? 'You can retry now.'
          : 'Wait a moment before retrying.';
      icon = 'hourglass';
      break;
    }
    case 'CLIENT_TIMEOUT':
    case 'UPSTREAM_TIMEOUT':
      title = 'Request timed out'; message = 'The data did not arrive in time. Try again.'; icon = 'hourglass';
      break;
    case 'UPSTREAM_SCHEMA':
    case 'UPSTREAM_UNAVAILABLE':
      if (props.context === 'pool-search') {
        title = 'Pool search unavailable';
        message = 'Pool data could not be read right now. This is not a sign that no pools exist. Try again.';
        break;
      }
      title = 'Temporary data error'; message = 'Trade data could not be loaded right now. Try again.';
      break;
    case 'NETWORK_ERROR':
    case 'INVALID_RESPONSE':
      title = 'Temporary data error'; message = 'Trade data could not be loaded right now. Try again.';
      break;
    case 'INVALID_REQUEST':
    case 'TOO_LARGE':
      title = 'Invalid request'; message = 'The trade request could not be accepted.'; action = undefined;
      break;
    case 'NOT_FOUND':
    case 'METHOD_NOT_ALLOWED':
      message = 'This request is not available.'; action = undefined;
      break;
  }

  return (
    <div className="status-banner status-problem">
      <Icon name={icon} />
      <div>
        <div role="alert"><h2>{title}</h2><p>{message}</p>{error.requestId && <p className="request-id mono">Request ID: {error.requestId}</p>}</div>
        {action && (
          <button className="button button-secondary" type="button" disabled={props.retryDisabled} onClick={action.run}>
            <Icon name="refresh" size={17} /> {action.label}
          </button>
        )}
      </div>
    </div>
  );
}

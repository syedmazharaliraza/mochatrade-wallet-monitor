import type { ConnectionStatus } from '../core/socket';

// Connection health only; a quiet wallet is still "Live" because the last trade time is shown apart.
export function liveStatusText(connection: ConnectionStatus, isSubscribed: boolean): string {
  switch (connection) {
    case 'live':
      return isSubscribed ? 'Live' : 'Subscribing…';
    case 'connecting':
      return 'Connecting…';
    case 'reconnecting':
      return 'Reconnecting…';
    case 'offline':
      return 'Offline, retrying';
  }
}

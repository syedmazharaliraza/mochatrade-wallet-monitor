import type { StoredAlert } from '../storage/store';
import { formatUsd } from '../core/fills';
import type { SyncStatus } from '../core/feed';
import type { ConnectionStatus } from '../core/socket';

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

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
    case 'paused':
      return 'Paused';
  }
}

export function formatRelativeTime(now: number, time: number): string {
  const elapsed = now - time;
  if (elapsed < 10 * SECOND_MS) {
    return 'just now';
  }
  if (elapsed < MINUTE_MS) {
    return `${Math.floor(elapsed / SECOND_MS)} s ago`;
  }
  if (elapsed < HOUR_MS) {
    return `${Math.floor(elapsed / MINUTE_MS)} min ago`;
  }
  if (elapsed < 2 * DAY_MS) {
    return `${Math.floor(elapsed / HOUR_MS)} h ago`;
  }
  return `${Math.floor(elapsed / DAY_MS)} d ago`;
}

export function lastTradeText(
  now: number,
  lastFillTime: number | undefined,
  syncStatus: SyncStatus,
): string {
  if (lastFillTime !== undefined) {
    return `last trade ${formatRelativeTime(now, lastFillTime)}`;
  }
  return syncStatus === 'idle' || syncStatus === 'loading' ? 'loading trades' : 'no perp trades';
}

interface SyncContext {
  isSubscribed: boolean;
  hasHole: boolean;
}

// Null when there is nothing to say; `synced` and a plain first load stay quiet. `partial` means
// fills may be lost for good, a hole only means they are not fetched yet.
export function syncStatusText(syncStatus: SyncStatus, context: SyncContext): string | null {
  switch (syncStatus) {
    case 'loading':
      return 'Loading history…';
    case 'recovering':
      return 'Catching up on missed trades…';
    case 'failed':
      return 'Could not sync trades';
    case 'partial':
      return 'Some trades may be missing';
    case 'stale':
      if (!context.isSubscribed) {
        return 'Out of date until the connection is back';
      }
      return context.hasHole ? 'Some trades are not loaded yet' : 'Out of date';
    case 'idle':
    case 'synced':
      return null;
  }
}

export function alertSummary(alert: StoredAlert): string {
  const side = alert.side === 'B' ? 'Buy' : 'Sell';
  return `${alert.coin} ${side} ${formatUsd(alert.notional)}`;
}

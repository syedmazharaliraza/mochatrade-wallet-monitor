import type { FillOrigin } from './feed';
import { isRecord, parseFills, type ParsedFills } from './fills';

export type ConnectionStatus = 'connecting' | 'live' | 'reconnecting' | 'offline' | 'paused';

export interface SocketCallbacks {
  onStatusChange: (status: ConnectionStatus) => void;
  onSubscriptionChange: (user: string, isSubscribed: boolean) => void;
  onFills: (
    user: string,
    parsed: ParsedFills,
    origin: Extract<FillOrigin, 'snapshot' | 'live'>,
  ) => void;
  onError: (message: string) => void;
}

export interface FeedSocket {
  subscribe: (user: string) => void;
  // Closes the connection and stops every timer while the app is in the background; the
  // subscriptions are kept so resume() restores them.
  pause: () => void;
  // Delivers batches still queued for the 120 ms window, so the caller can change its state first.
  flushPending: () => void;
  resume: () => void;
  // Skips the remaining backoff when the network is reported back; a no-op unless a retry is waiting.
  reconnectNow: () => void;
  dispose: () => void;
}

const SOCKET_URL = 'wss://api.hyperliquid.xyz/ws';
const PING_INTERVAL_MS = 50_000;
const LIVENESS_TIMEOUT_MS = 10_000;
const MAX_ERROR_LENGTH = 200;
const LIVE_BATCH_MS = 120;
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;
const OFFLINE_AFTER_FAILED_ATTEMPTS = 3;

function mergeParsedFills(queued: ParsedFills, next: ParsedFills): ParsedFills {
  return {
    fills: queued.fills.concat(next.fills),
    droppedCount: queued.droppedCount + next.droppedCount,
    rawCount: queued.rawCount + next.rawCount,
    rawOldestTime:
      queued.rawOldestTime === null || next.rawOldestTime === null
        ? (queued.rawOldestTime ?? next.rawOldestTime)
        : Math.min(queued.rawOldestTime, next.rawOldestTime),
    rawNewestTime:
      queued.rawNewestTime === null || next.rawNewestTime === null
        ? (queued.rawNewestTime ?? next.rawNewestTime)
        : Math.max(queued.rawNewestTime, next.rawNewestTime),
  };
}

export function createFeedSocket(callbacks: SocketCallbacks): FeedSocket {
  const subscribedUsers = new Set<string>();
  const pendingLiveFills = new Map<string, ParsedFills>();
  let socket: WebSocket | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let livenessTimer: ReturnType<typeof setTimeout> | null = null;
  let failedAttempts = 0;
  let isDisposed = false;
  let isPaused = false;

  function send(message: object): void {
    if (socket !== null && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }

  function sendSubscribe(user: string): void {
    send({ method: 'subscribe', subscription: { type: 'userFills', user } });
  }

  function flushPendingLiveFills(): void {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
    }
    flushLiveFills();
  }

  function flushLiveFills(): void {
    flushTimer = null;
    const batches = Array.from(pendingLiveFills);
    pendingLiveFills.clear();
    for (const [user, parsed] of batches) {
      callbacks.onFills(user, parsed, 'live');
    }
  }

  function queueLiveFills(user: string, parsed: ParsedFills): void {
    const queued = pendingLiveFills.get(user);
    pendingLiveFills.set(user, queued === undefined ? parsed : mergeParsedFills(queued, parsed));
    if (flushTimer === null) {
      flushTimer = setTimeout(flushLiveFills, LIVE_BATCH_MS);
    }
  }

  function handleUserFills(data: unknown): void {
    if (!isRecord(data) || typeof data.user !== 'string') {
      return;
    }
    const user = data.user.toLowerCase();
    if (!subscribedUsers.has(user)) {
      return;
    }
    const parsed = parseFills(data.fills);
    // Live frames have no isSnapshot key at all, so only an explicit true marks a snapshot.
    if (data.isSnapshot === true) {
      callbacks.onFills(user, parsed, 'snapshot');
    } else if (parsed.rawCount > 0) {
      queueLiveFills(user, parsed);
    }
  }

  function handleSubscriptionResponse(data: unknown): void {
    if (!isRecord(data) || data.method !== 'subscribe' || !isRecord(data.subscription)) {
      return;
    }
    const { type, user } = data.subscription;
    if (type !== 'userFills' || typeof user !== 'string') {
      return;
    }
    const normalizedUser = user.toLowerCase();
    if (subscribedUsers.has(normalizedUser)) {
      // An accepted subscription is the proof of a healthy connection that resets the backoff.
      failedAttempts = 0;
      callbacks.onSubscriptionChange(normalizedUser, true);
    }
  }

  function handleMessage(raw: unknown): void {
    if (typeof raw !== 'string') {
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (!isRecord(message)) {
      return;
    }
    clearLivenessTimer();
    if (message.channel === 'userFills') {
      handleUserFills(message.data);
    } else if (message.channel === 'subscriptionResponse') {
      handleSubscriptionResponse(message.data);
    } else if (message.channel === 'error' && typeof message.data === 'string') {
      callbacks.onError(message.data.slice(0, MAX_ERROR_LENGTH));
    }
  }

  function clearLivenessTimer(): void {
    if (livenessTimer !== null) {
      clearTimeout(livenessTimer);
      livenessTimer = null;
    }
  }

  function stopTimers(): void {
    if (pingTimer !== null) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    clearLivenessTimer();
  }

  function scheduleReconnect(): void {
    failedAttempts += 1;
    callbacks.onStatusChange(
      failedAttempts >= OFFLINE_AFTER_FAILED_ATTEMPTS ? 'offline' : 'reconnecting',
    );
    const ceiling = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (failedAttempts - 1));
    const delay = ceiling / 2 + Math.random() * (ceiling / 2);
    reconnectTimer = setTimeout(connect, delay);
  }

  // Also used when a socket goes silent: a half-open connection never fires onclose by itself.
  function abandonSocket(ws: WebSocket): void {
    if (socket !== ws) {
      return;
    }
    socket = null;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.close();
    stopTimers();
    flushPendingLiveFills();
    subscribedUsers.forEach((user) => callbacks.onSubscriptionChange(user, false));
    scheduleReconnect();
  }

  function ping(ws: WebSocket): void {
    send({ method: 'ping' });
    if (livenessTimer === null) {
      livenessTimer = setTimeout(() => abandonSocket(ws), LIVENESS_TIMEOUT_MS);
    }
  }

  function connect(): void {
    reconnectTimer = null;
    const ws = new WebSocket(SOCKET_URL);
    socket = ws;
    // A connect that never opens is bounded by the same timer, cleared by the first frame.
    livenessTimer = setTimeout(() => abandonSocket(ws), LIVENESS_TIMEOUT_MS);

    ws.onopen = () => {
      callbacks.onStatusChange('live');
      subscribedUsers.forEach(sendSubscribe);
      pingTimer = setInterval(() => ping(ws), PING_INTERVAL_MS);
    };
    ws.onmessage = (event) => handleMessage(event.data);
    ws.onclose = () => abandonSocket(ws);
  }

  connect();

  return {
    subscribe: (user) => {
      const normalizedUser = user.toLowerCase();
      if (isDisposed || subscribedUsers.has(normalizedUser)) {
        return;
      }
      subscribedUsers.add(normalizedUser);
      sendSubscribe(normalizedUser);
    },

    pause: () => {
      if (isDisposed || isPaused) {
        return;
      }
      isPaused = true;
      stopTimers();
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      // Delivered before the close so the session still sees the foreground flag it already cleared.
      flushPendingLiveFills();
      const closingSocket = socket;
      socket = null;
      if (closingSocket !== null) {
        closingSocket.onopen = null;
        closingSocket.onmessage = null;
        closingSocket.onclose = null;
        closingSocket.close();
      }
      subscribedUsers.forEach((user) => callbacks.onSubscriptionChange(user, false));
      callbacks.onStatusChange('paused');
    },

    flushPending: flushPendingLiveFills,

    resume: () => {
      if (isDisposed || !isPaused) {
        return;
      }
      isPaused = false;
      failedAttempts = 0;
      callbacks.onStatusChange('reconnecting');
      connect();
    },

    reconnectNow: () => {
      if (isDisposed || isPaused || reconnectTimer === null) {
        return;
      }
      clearTimeout(reconnectTimer);
      connect();
    },

    dispose: () => {
      isDisposed = true;
      stopTimers();
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      pendingLiveFills.clear();
      subscribedUsers.clear();
      const closingSocket = socket;
      socket = null;
      if (closingSocket !== null) {
        closingSocket.onopen = null;
        closingSocket.onmessage = null;
        closingSocket.onclose = null;
        closingSocket.close();
      }
    },
  };
}

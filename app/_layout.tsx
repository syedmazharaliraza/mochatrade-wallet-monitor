import NetInfo from '@react-native-community/netinfo';
import { Stack } from 'expo-router';
import { useEffect, useMemo, type ReactNode } from 'react';
import { AppState, Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { walletConfig, type WalletConfig } from '../src/config/wallets';
import { createRequestQueue } from '../src/core/history';
import {
  createSession,
  restoreAuth,
  SessionContext,
  useAuth,
  type Session,
} from '../src/core/session';
import { Notice } from '../src/ui/Notice';

export { ErrorBoundary } from 'expo-router';

const requestQueue = createRequestQueue();
// A browser tab that is hidden for a moment (switching tabs) keeps its connection; only a longer
// absence closes it.
const WEB_HIDDEN_GRACE_MS = 5_000;

// Native: the app is paused in the background, while 'inactive' (a system sheet or app switcher)
// only stops alerts. Web: a hidden tab stops alerts at once and is paused after a grace period.
function useAppLifecycle(session: Session | null): void {
  useEffect(() => {
    if (session === null) {
      return;
    }
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    const clearGraceTimer = () => {
      if (graceTimer !== null) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
    };
    const handleStateChange = (state: string) => {
      clearGraceTimer();
      if (state === 'active') {
        session.resume();
        return;
      }
      if (state !== 'background' && state !== 'inactive') {
        return;
      }
      session.setForeground(false);
      if (Platform.OS === 'web') {
        graceTimer = setTimeout(session.pause, WEB_HIDDEN_GRACE_MS);
      } else if (state === 'background') {
        session.pause();
      }
    };
    const subscription = AppState.addEventListener('change', handleStateChange);
    // A session created while the app is already in the background gets no change event.
    const initialState = AppState.currentState;
    if (typeof initialState === 'string' && initialState !== 'active') {
      handleStateChange(initialState);
    }
    return () => {
      clearGraceTimer();
      subscription.remove();
    };
  }, [session]);

  // Socket close plus backoff stays the real recovery; this only skips the wait once the
  // device reports a network again.
  useEffect(() => {
    if (session === null) {
      return;
    }
    let wasConnected: boolean | null = null;
    return NetInfo.addEventListener((netState) => {
      const isConnected = netState.isConnected === true;
      if (isConnected && wasConnected === false) {
        session.reconnectNow();
      }
      wasConnected = isConnected;
    });
  }, [session]);
}

function SessionScope({
  wallets,
  children,
}: {
  wallets: readonly WalletConfig[];
  children: ReactNode;
}) {
  const { profile } = useAuth();
  const profileId = profile?.id ?? null;
  // A session belongs to one profile, so signing out or switching profile disposes it and a
  // new one starts for the next profile. Creating it is side-effect free until start().
  const session = useMemo(
    () => (profileId === null ? null : createSession(wallets, profileId, requestQueue)),
    [wallets, profileId],
  );

  // dispose() aborts in-flight work and start() reopens the socket, so a StrictMode or Fast Refresh
  // dispose-then-start cycle restarts the same session cleanly.
  useEffect(() => {
    if (session === null) {
      return;
    }
    session.start();
    return session.dispose;
  }, [session]);

  useAppLifecycle(session);

  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

function ValidRootLayout({ wallets }: { wallets: readonly WalletConfig[] }) {
  useEffect(() => {
    void restoreAuth();
  }, []);

  return (
    <SafeAreaProvider>
      <SessionScope wallets={wallets}>
        <Stack screenOptions={{ headerShown: false }} />
      </SessionScope>
    </SafeAreaProvider>
  );
}

export default function RootLayout() {
  if (!walletConfig.isValid) {
    return <Notice title="Wallet configuration is invalid" lines={walletConfig.errors} />;
  }
  return <ValidRootLayout wallets={walletConfig.wallets} />;
}

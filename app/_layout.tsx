import { Stack } from 'expo-router';
import { useEffect, useMemo, type ReactNode } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { walletConfig, type WalletConfig } from '../src/config/wallets';
import { createRequestQueue } from '../src/core/history';
import { createSession, restoreAuth, SessionContext, useAuth } from '../src/core/session';
import { Notice } from '../src/ui/Notice';

const requestQueue = createRequestQueue();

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

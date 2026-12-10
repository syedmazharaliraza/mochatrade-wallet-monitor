import { Stack } from 'expo-router';
import { useEffect, useState } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { walletConfig, type WalletConfig } from '../src/config/wallets';
import { createSession, SessionContext } from '../src/core/session';
import { Notice } from '../src/ui/Notice';

function SessionLayout({ wallets }: { wallets: readonly WalletConfig[] }) {
  const [session] = useState(() => createSession(wallets));

  // dispose() aborts in-flight work and start() reopens the socket, so a StrictMode or Fast Refresh
  // dispose-then-start cycle restarts the same session cleanly.
  useEffect(() => {
    session.start();
    return session.dispose;
  }, [session]);

  return (
    <SafeAreaProvider>
      <SessionContext.Provider value={session}>
        <Stack screenOptions={{ headerShown: false }} />
      </SessionContext.Provider>
    </SafeAreaProvider>
  );
}

export default function RootLayout() {
  if (!walletConfig.isValid) {
    return <Notice title="Wallet configuration is invalid" lines={walletConfig.errors} />;
  }
  return <SessionLayout wallets={walletConfig.wallets} />;
}

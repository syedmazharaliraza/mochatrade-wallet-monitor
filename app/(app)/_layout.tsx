import { Stack } from 'expo-router';

export default function AppLayout() {
  return (
    <Stack>
      <Stack.Screen name="index" options={{ title: 'Wallets' }} />
      <Stack.Screen name="wallets/[address]" options={{ title: 'Activity' }} />
    </Stack>
  );
}

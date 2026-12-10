import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { OlderStatus } from '../core/feed';
import { colors } from './colors';

interface OlderFooterProps {
  olderStatus: OlderStatus;
  onLoadOlder: () => void;
}

function footerContent(olderStatus: OlderStatus): { text: string; actionLabel: string | null } {
  switch (olderStatus) {
    case 'idle':
      return { text: '', actionLabel: 'Load older' };
    case 'loading':
      return { text: 'Loading older trades…', actionLabel: null };
    case 'failed':
      return { text: 'Could not load older trades', actionLabel: 'Retry' };
    case 'exhausted':
      return { text: 'Start of available history', actionLabel: null };
    case 'limit':
      return { text: 'Retention limit reached', actionLabel: null };
  }
}

export function OlderFooter({ olderStatus, onLoadOlder }: OlderFooterProps) {
  const { text, actionLabel } = footerContent(olderStatus);
  return (
    <View style={styles.container}>
      {text === '' ? null : <Text style={styles.text}>{text}</Text>}
      {actionLabel === null ? null : (
        <Pressable accessibilityRole="button" onPress={onLoadOlder} style={styles.action}>
          <Text style={styles.actionLabel}>{actionLabel}</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, alignItems: 'center', gap: 8 },
  text: { fontSize: 13, color: colors.mutedText, textAlign: 'center' },
  action: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
  },
  actionLabel: { fontSize: 15, fontWeight: '600', color: colors.text },
});

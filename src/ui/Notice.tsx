import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from './colors';

interface NoticeProps {
  title: string;
  lines?: readonly string[];
  actionLabel?: string;
  onAction?: () => void;
}

export function Notice({ title, lines = [], actionLabel, onAction }: NoticeProps) {
  return (
    <View style={styles.container}>
      <Text style={styles.title}>{title}</Text>
      {lines.map((line, index) => (
        <Text key={index} style={styles.line}>
          {line}
        </Text>
      ))}
      {actionLabel !== undefined && onAction !== undefined ? (
        <Pressable accessibilityRole="button" onPress={onAction} style={styles.action}>
          <Text style={styles.actionLabel}>{actionLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 8 },
  title: { fontSize: 18, fontWeight: '600', color: colors.text, textAlign: 'center' },
  line: { fontSize: 14, color: colors.mutedText, textAlign: 'center' },
  action: {
    marginTop: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
  },
  actionLabel: { fontSize: 15, fontWeight: '600', color: colors.text },
});

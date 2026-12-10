import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { WalletFilters } from '../core/feed';
import { colors } from './colors';

const SIDE_OPTIONS: readonly { value: WalletFilters['side']; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'B', label: 'Buy' },
  { value: 'A', label: 'Sell' },
];

interface FilterBarProps {
  filters: WalletFilters;
  onChange: (filters: WalletFilters) => void;
}

export function FilterBar({ filters, onChange }: FilterBarProps) {
  return (
    <View style={styles.container}>
      <TextInput
        style={styles.input}
        value={filters.symbol}
        onChangeText={(symbol) => onChange({ ...filters, symbol })}
        placeholder="Filter by symbol"
        placeholderTextColor={colors.mutedText}
        autoCapitalize="characters"
        autoCorrect={false}
        accessibilityLabel="Filter by symbol"
      />
      <View style={styles.segments}>
        {SIDE_OPTIONS.map((option) => {
          const isSelected = filters.side === option.value;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected }}
              onPress={() => onChange({ ...filters, side: option.value })}
              style={[styles.segment, isSelected ? styles.segmentSelected : null]}
            >
              <Text style={[styles.segmentLabel, isSelected ? styles.segmentLabelSelected : null]}>
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { paddingHorizontal: 16, paddingVertical: 8, gap: 8 },
  input: {
    height: 40,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    fontSize: 15,
    color: colors.text,
  },
  segments: { flexDirection: 'row', borderRadius: 8, borderWidth: 1, borderColor: colors.border },
  segment: { flex: 1, paddingVertical: 8, alignItems: 'center' },
  segmentSelected: { backgroundColor: colors.text },
  segmentLabel: { fontSize: 14, fontWeight: '600', color: colors.text },
  segmentLabelSelected: { color: colors.background },
});

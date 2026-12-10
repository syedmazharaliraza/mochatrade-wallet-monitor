import { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { Fill } from '../core/fills';
import { colors } from './colors';

const FILL_ROW_HEIGHT = 64;
// Rows have a fixed height, so large system fonts are only allowed to grow a little.
const MAX_FONT_SCALE = 1.2;

interface FillRowProps {
  fill: Fill;
}

export const FillRow = memo(function FillRow({ fill }: FillRowProps) {
  const isBuy = fill.side === 'B';
  return (
    <View style={styles.row}>
      <View style={styles.line}>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={styles.coin} numberOfLines={1}>
          {fill.coin}
        </Text>
        <Text
          maxFontSizeMultiplier={MAX_FONT_SCALE}
          style={[styles.side, { color: isBuy ? colors.buy : colors.sell }]}
        >
          {isBuy ? 'Buy' : 'Sell'}
        </Text>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={styles.notional} numberOfLines={1}>
          {fill.notionalText}
        </Text>
      </View>
      <View style={styles.line}>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={styles.detail} numberOfLines={1}>
          {fill.sz} @ {fill.px}
        </Text>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={styles.detail} numberOfLines={1}>
          {fill.timeText}
        </Text>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  row: {
    height: FILL_ROW_HEIGHT,
    paddingHorizontal: 16,
    justifyContent: 'center',
    gap: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  line: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  coin: { flexShrink: 1, fontSize: 16, fontWeight: '600', color: colors.text },
  side: { fontSize: 14, fontWeight: '600' },
  notional: { marginLeft: 'auto', fontSize: 16, color: colors.text },
  detail: { flexShrink: 1, fontSize: 13, color: colors.mutedText },
});

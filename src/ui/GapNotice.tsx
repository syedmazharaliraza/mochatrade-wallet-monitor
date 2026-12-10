import { memo } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import type { GapRow } from '../core/feed';
import { colors } from './colors';

const GAP_NOTICE_HEIGHT = 48;
const MAX_FONT_SCALE = 1.2;

const gapTimeFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

function gapText(gap: GapRow): string {
  if (gap.isPossibleLoss) {
    return `Some trades at ${gapTimeFormatter.format(gap.start)} may be missing`;
  }
  return `Trades between ${gapTimeFormatter.format(gap.start)} and ${gapTimeFormatter.format(gap.end)} are not loaded · Tap to load`;
}

interface GapNoticeProps {
  gap: GapRow;
  onLoad: () => void;
}

// A possible loss cannot be fetched again, so only a hole is pressable.
export const GapNotice = memo(function GapNotice({ gap, onLoad }: GapNoticeProps) {
  return (
    <Pressable
      accessibilityRole={gap.isPossibleLoss ? 'text' : 'button'}
      disabled={gap.isPossibleLoss}
      onPress={onLoad}
      style={styles.row}
    >
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={styles.text} numberOfLines={2}>
        {gapText(gap)}
      </Text>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: {
    height: GAP_NOTICE_HEIGHT,
    paddingHorizontal: 16,
    justifyContent: 'center',
    backgroundColor: colors.gapBackground,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  text: { fontSize: 13, fontStyle: 'italic', color: colors.mutedText, textAlign: 'center' },
});

import { useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { useStore } from 'zustand';
import { parseThreshold } from '../core/alerts';
import { formatUsd } from '../core/fills';
import { useSession } from '../core/session';
import { colors } from './colors';

interface AlertSettingsProps {
  address: string;
  label: string;
}

// Plain decimal text: String() would turn small or large thresholds into exponent notation,
// which the threshold parser rejects.
function formatThresholdText(threshold: number): string {
  return threshold.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 20 });
}

function AlertForm({ address, label }: AlertSettingsProps) {
  const { recordsStore, saveAlertRule } = useSession();
  const rule = useStore(recordsStore, (state) => state.byAddress[address]?.rule ?? null);
  const savedText = rule === null ? '' : formatThresholdText(rule.threshold);
  const [thresholdText, setThresholdText] = useState(savedText);
  const [error, setError] = useState<string | null>(null);
  const isEnabled = rule?.enabled ?? false;
  const parsedText = parseThreshold(thresholdText);
  // Compared by value so "10000.50" and "010000" do not read as unsaved after saving.
  const hasUnsavedText = parsedText.isValid
    ? parsedText.value !== rule?.threshold
    : thresholdText.trim() !== savedText;

  const save = (enabled: boolean, text: string) => {
    const result = saveAlertRule(address, { enabled, threshold: text });
    setError(result.isValid ? null : result.error);
  };

  const handleToggle = (enabled: boolean) => {
    // Unusable text falls back to the saved threshold, so turning alerts off never needs valid text.
    const canUseText = parseThreshold(thresholdText).isValid || rule === null;
    save(enabled, canUseText ? thresholdText : savedText);
  };

  const summary = isEnabled
    ? `Alert when ${label} executes a trade worth at least ${formatUsd(rule?.threshold ?? 0)}`
    : 'Alerts are off for this wallet';

  return (
    <View style={styles.container}>
      <View style={styles.row}>
        <Text style={styles.title}>Alert</Text>
        <Switch
          value={isEnabled}
          onValueChange={handleToggle}
          accessibilityLabel="Alerts enabled"
        />
      </View>
      <View style={styles.row}>
        <TextInput
          style={[styles.input, error === null ? null : styles.inputInvalid]}
          value={thresholdText}
          onChangeText={setThresholdText}
          keyboardType="decimal-pad"
          placeholder="Minimum trade value in USD"
          placeholderTextColor={colors.mutedText}
          autoCorrect={false}
          accessibilityLabel="Alert threshold in USD"
          onSubmitEditing={() => save(isEnabled, thresholdText)}
        />
        <Pressable
          accessibilityRole="button"
          onPress={() => save(isEnabled, thresholdText)}
          style={styles.save}
        >
          <Text style={styles.saveLabel}>Save</Text>
        </Pressable>
      </View>
      {error === null ? null : <Text style={styles.error}>{error}</Text>}
      {hasUnsavedText ? <Text style={styles.summary}>Unsaved changes</Text> : null}
      <Text style={styles.summary}>{summary}</Text>
    </View>
  );
}

export function AlertSettings(props: AlertSettingsProps) {
  const { recordsStore } = useSession();
  const isLoaded = useStore(recordsStore, (state) => state.isLoaded);
  // The form's initial values come from the stored rule, so it waits until records are loaded.
  return isLoaded ? <AlertForm {...props} /> : null;
}

const styles = StyleSheet.create({
  container: { paddingHorizontal: 16, paddingVertical: 8, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.text },
  input: {
    flex: 1,
    height: 40,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    fontSize: 15,
    color: colors.text,
  },
  inputInvalid: { borderColor: colors.sell },
  save: {
    height: 40,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
    backgroundColor: colors.accent,
  },
  saveLabel: { fontSize: 15, fontWeight: '600', color: colors.background },
  error: { fontSize: 13, color: colors.sell },
  summary: { fontSize: 13, color: colors.mutedText },
});

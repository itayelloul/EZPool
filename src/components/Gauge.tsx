import { StyleSheet, Text, View } from 'react-native';
import { STATUS_LABEL, STATUS_TONE, rangeStatus } from '../lib/display';
import { colors, font } from '../theme';
import { Pill } from './Pill';
import { RangeBar } from './RangeBar';

/** A reading against its target band, with a text status so color is never the only signal. */
export function Gauge({ label, value, unit, digits, low, high, min, max, near }: {
  label: string; value: number | null; unit?: string; digits: number;
  low: number; high: number; min: number; max: number; near: number;
}) {
  const fmt = (v: number) => v.toFixed(digits);
  const status = value == null ? null : rangeStatus(value, low, high, near);
  const valueText = value == null ? '--' : fmt(value);
  const a11y = value == null
    ? `${label}, no reading`
    : `${label} ${valueText}${unit ? ` ${unit}` : ''}, ${STATUS_LABEL[status!]}, target ${fmt(low)} to ${fmt(high)}`;
  return (
    <View accessible accessibilityLabel={a11y} style={styles.wrap}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.row}>
        <Text style={styles.value} maxFontSizeMultiplier={1.6}>{valueText}</Text>
        {unit && <Text style={styles.unit}>{unit}</Text>}
      </View>
      {status && <Pill text={STATUS_LABEL[status]} tone={STATUS_TONE[status]} />}
      <RangeBar value={value} low={low} high={high} min={min} max={max} fmt={fmt} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, minWidth: 150, gap: 4 },
  label: { fontSize: font.body, color: colors.textMuted, fontWeight: '500' },
  row: { flexDirection: 'row', alignItems: 'baseline', gap: 4 },
  value: { fontSize: font.big, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] },
  unit: { fontSize: font.body, color: colors.textMuted },
});

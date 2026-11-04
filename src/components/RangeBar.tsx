import { StyleSheet, Text, View } from 'react-native';
import { colors, font, radius } from '../theme';

/** Horizontal scale with the target band shaded and a marker at the current value. */
export function RangeBar({ value, low, high, min, max, fmt = (v: number) => String(v) }: {
  value: number | null; low: number; high: number; min: number; max: number; fmt?: (v: number) => string;
}) {
  const pct = (v: number) => `${(Math.min(max, Math.max(min, v)) - min) / (max - min) * 100}%` as const;
  return (
    <View accessible={false}>
      <View style={styles.track}>
        <View style={[styles.band, { left: pct(low), width: `${(high - low) / (max - min) * 100}%` }]} />
        {value != null && <View style={[styles.marker, { left: pct(value) }]} />}
      </View>
      <View style={styles.labels}>
        <Text style={styles.label}>{fmt(min)}</Text>
        <Text style={styles.label}>target {fmt(low)} to {fmt(high)}</Text>
        <Text style={styles.label}>{fmt(max)}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  track: { height: 10, borderRadius: radius.pill, backgroundColor: colors.track, overflow: 'visible', marginTop: 6 },
  band: { position: 'absolute', top: 0, bottom: 0, backgroundColor: colors.band, borderRadius: radius.pill },
  marker: {
    position: 'absolute', top: -5, width: 4, height: 20, marginLeft: -2, borderRadius: 2, backgroundColor: colors.text,
  },
  labels: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 },
  label: { fontSize: font.small, color: colors.textMuted },
});

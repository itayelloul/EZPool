import { StyleSheet, Text, View } from 'react-native';
import { clockTime, shortDate } from '../lib/display';
import type { Alert } from '../data/types';
import { colors, font, radius, space, toneColors } from '../theme';
import { Pill } from './Pill';

const SEVERITY = {
  safety: { label: 'Safety', tone: 'bad' },
  warning: { label: 'Warning', tone: 'warn' },
  info: { label: 'Info', tone: 'neutral' },
} as const;

export function AlertCard({ alert, banner }: { alert: Alert; banner?: boolean }) {
  const s = SEVERITY[alert.severity];
  const c = toneColors[s.tone];
  return (
    <View style={[styles.card, banner && { backgroundColor: c.bg, borderColor: c.fg }]}
      accessible accessibilityLabel={`${s.label} alert: ${alert.title}. ${alert.body}`}>
      <View style={styles.top}>
        <Pill text={alert.resolvedTs ? `${s.label} · resolved` : s.label} tone={alert.resolvedTs ? 'neutral' : s.tone} />
        <Text style={styles.time}>{shortDate(alert.ts)} · {clockTime(alert.ts)}</Text>
      </View>
      <Text style={styles.title}>{alert.title}</Text>
      <Text style={styles.body}>{alert.body}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.card, borderRadius: radius.md, padding: space.lg, gap: 6,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border,
  },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  time: { fontSize: font.small, color: colors.textMuted },
  title: { fontSize: font.title, fontWeight: '600', color: colors.text },
  body: { fontSize: font.body, color: colors.text, lineHeight: 21 },
});

import { Pressable, StyleSheet, Text, View } from 'react-native';
import { shortDate } from '../lib/display';
import type { TankView } from '../hooks/useSupply';
import { colors, font, radius, space } from '../theme';
import { Pill } from './Pill';

const NAMES = { chlorine: 'Chlorine', acid: 'Acid' } as const;

export function fmtDaysLeft(days: number) {
  if (!Number.isFinite(days)) return 'No recent use';
  if (days < 1) return 'Less than 1 day left';
  return `About ${Math.floor(days)} days left`;
}

/** One tank: level state from the low switch, estimated days left, last refill. */
export function TankCard({ tank, onRefill, compact }: { tank: TankView; onRefill?: () => void; compact?: boolean }) {
  const tone = tank.low ? 'bad' : tank.needsRefill ? 'warn' : 'ok';
  const state = tank.low ? 'Low (switch tripped)' : tank.needsRefill ? 'Refill soon' : 'OK';
  const fill = Math.max(0, Math.min(1, tank.remainingGal / tank.capacityGal));
  return (
    <View style={styles.wrap} accessible={!onRefill}
      accessibilityLabel={`${NAMES[tank.chem]} tank, ${state}, ${fmtDaysLeft(tank.daysLeft)}`}>
      <View style={styles.row}>
        <Text style={styles.name}>{NAMES[tank.chem]}</Text>
        <Pill text={state} tone={tone} />
      </View>
      <Text style={styles.days}>{fmtDaysLeft(tank.daysLeft)}</Text>
      <View style={styles.track}><View style={[styles.fill, { width: `${fill * 100}%` }]} /></View>
      {!compact && (
        <Text style={styles.meta}>
          About {tank.remainingGal.toFixed(1)} of {tank.capacityGal} gal · refilled {shortDate(tank.lastRefill)}
        </Text>
      )}
      {onRefill && (
        <Pressable onPress={onRefill} style={styles.button} accessibilityRole="button"
          accessibilityLabel={`I refilled the ${NAMES[tank.chem].toLowerCase()} tank`}>
          <Text style={styles.buttonText}>I refilled</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, minWidth: 150, gap: 6 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.sm },
  name: { fontSize: font.body, fontWeight: '600', color: colors.text },
  days: { fontSize: font.body, color: colors.text },
  track: { height: 8, borderRadius: radius.pill, backgroundColor: colors.track, overflow: 'hidden' },
  fill: { height: '100%', backgroundColor: colors.primary },
  meta: { fontSize: font.small, color: colors.textMuted },
  button: {
    marginTop: space.xs, alignSelf: 'flex-start', paddingHorizontal: space.md, paddingVertical: space.sm,
    borderRadius: radius.sm, borderWidth: 1, borderColor: colors.primary,
  },
  buttonText: { color: colors.primary, fontWeight: '600', fontSize: font.body },
});

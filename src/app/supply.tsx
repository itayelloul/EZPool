import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Card } from '../components/Card';
import { TankCard } from '../components/TankCard';
import type { Chem } from '../data/types';
import { useActions, useDevice } from '../hooks/data';
import { useBle } from '../hooks/useBle';
import { useTank } from '../hooks/useSupply';
import { confirmAction } from '../lib/confirm';
import { fmtFlOz } from '../lib/format';
import { DAY, SPEC, chlorineStrengthAfterDays, mlToGal } from '../lib/formulas';
import { colors, font, radius, space } from '../theme';

const SAFETY = [
  'Pause dosing before you open a tank.',
  'Open one tank at a time.',
  'Never mix chlorine and acid, or pour one into the other’s container.',
  'Wear gloves and eye protection.',
];
const NAMES: Record<Chem, string> = { chlorine: 'chlorine tank', acid: 'acid jug' };

export default function SupplyScreen() {
  return useBle() ? <NoTanks /> : <TankSupply />;
}

/** The Bluetooth controller has no tanks or level sensors, so the app cannot estimate supply. */
function NoTanks() {
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Card title="Supply">
        <Text style={styles.body}>
          This controller does not track chemical levels. Check your containers yourself. The dose log shows how much of each
          chemical was pumped.
        </Text>
      </Card>
    </ScrollView>
  );
}

function TankSupply() {
  const device = useDevice();
  const chlorine = useTank('chlorine');
  const acid = useTank('acid');
  const { markRefilled, updateSettings } = useActions();
  const paused = device.data?.settings.pausedDosing ?? false;

  const confirmRefill = (chem: Chem) => {
    confirmAction(
      `Did you refill the ${NAMES[chem]}?`,
      `${SAFETY.join(' ')}\n\nThis resets the supply estimate to a full ${NAMES[chem]}.`,
      'Yes, I refilled it', () => markRefilled(chem),
    );
  };

  const strength = chlorine.tank && device.data
    ? chlorineStrengthAfterDays(SPEC.chlorineStrengthFreshPct, Math.max(0, (Date.now() - chlorine.tank.lastRefill) / DAY),
      device.data.status.binTempF ?? 82)
    : null;

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Card title="Before you refill">
        {SAFETY.map(s => <Text key={s} style={styles.body}>• {s}</Text>)}
        {!paused && (
          <Pressable style={styles.button} onPress={() => updateSettings({ pausedDosing: true })} accessibilityRole="button">
            <Text style={styles.buttonText}>Pause dosing now</Text>
          </Pressable>
        )}
        {paused && <Text style={styles.ok}>Dosing is paused. Resume it from Home when you are done.</Text>}
      </Card>

      {chlorine.tank && (
        <Card>
          <TankCard tank={chlorine.tank} onRefill={() => confirmRefill('chlorine')} />
          <Text style={styles.muted}>
            Using about {fmtFlOz(chlorine.tank.dailyUseMl)} a day ({mlToGal(chlorine.tank.dailyUseMl * 7).toFixed(1)} gal a week).
            {strength != null && ` Bin strength is about ${strength.toFixed(1)}% (fresh is 12.5%); the device adjusts dose size from its readings.`}
          </Text>
        </Card>
      )}
      {acid.tank && (
        <Card>
          <TankCard tank={acid.tank} onRefill={() => confirmRefill('acid')} />
          <Text style={styles.muted}>Using about {fmtFlOz(acid.tank.dailyUseMl)} a day.</Text>
        </Card>
      )}

      <Text style={[styles.muted, styles.note]}>
        Each tank has a low-limit switch. Days left is an estimate from the last 7 days of dosing and resets when you tap
        “I refilled”. When a low switch trips, the estimate corrects itself to the reserve and you get an alert.
        EZ Pool never orders chemicals for you.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg, gap: space.md },
  body: { fontSize: font.body, color: colors.text, lineHeight: 22 },
  muted: { fontSize: font.small, color: colors.textMuted, lineHeight: 18 },
  note: { paddingHorizontal: space.xs },
  ok: { fontSize: font.body, color: colors.ok, fontWeight: '600' },
  button: {
    marginTop: space.sm, alignSelf: 'flex-start', paddingHorizontal: space.md, paddingVertical: space.sm,
    borderRadius: radius.sm, backgroundColor: colors.primary,
  },
  buttonText: { color: colors.primaryText, fontWeight: '600', fontSize: font.body },
});

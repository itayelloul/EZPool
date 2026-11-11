import { Link, router } from 'expo-router';
import { useEffect, useRef } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AlertCard } from '../../components/AlertCard';
import { Card } from '../../components/Card';
import { DoseRow } from '../../components/DoseRow';
import { Gauge } from '../../components/Gauge';
import { Pill } from '../../components/Pill';
import { TankCard } from '../../components/TankCard';
import { LoadError } from '../../components/StatusNotices';
import type { Alert } from '../../data/types';
import { useActions, useAlerts, useDevice, useDoses, useLatestReading } from '../../hooks/data';
import { useConnection } from '../../hooks/useConnection';
import { useNow } from '../../hooks/useNow';
import { useRecalibration } from '../../hooks/useRecalibration';
import { useTank } from '../../hooks/useSupply';
import { NEAR_EDGE, ago, clockTime, countdown, fcBand } from '../../lib/display';
import { confirmAction } from '../../lib/confirm';
import { fmtTempF } from '../../lib/format';
import { SPEC, nextCheckMs, readingAgeMin } from '../../lib/formulas';
import { needsRecalibration, recalReasonText } from '../../lib/recalibration';
import { recordReadingDisplayed, useScreenTiming } from '../../instrumentation/timing';
import { colors, font, radius, space } from '../../theme';

const SEVERITY_RANK = { safety: 0, warning: 1, info: 2 } as const;
const topAlert = (alerts: Alert[] | undefined) =>
  alerts?.filter(a => a.resolvedTs == null)
    .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.ts - a.ts)[0];

export default function HomeScreen() {
  const now = useNow();
  const device = useDevice();
  const reading = useLatestReading();
  const alerts = useAlerts();
  const doses = useDoses('all', 10);
  const chlorine = useTank('chlorine');
  const acid = useTank('acid');
  const { updateSettings } = useActions();
  const recal = useRecalibration();
  const conn = useConnection(device, now);
  useScreenTiming('home', {
    hasData: !!device.data && reading.data !== undefined, fromCache: device.fromCache || reading.fromCache,
  });
  // Delivery is measured on readings that arrive while Home is open, not the one already there at launch.
  const firstLiveId = useRef<string | null>(null);
  useEffect(() => {
    const r = reading.data;
    if (!r || reading.fromCache) return;
    if (firstLiveId.current == null) { firstLiveId.current = r.id; return; }
    if (r.id !== firstLiveId.current) recordReadingDisplayed(r);
  }, [reading.data, reading.fromCache]);

  if (device.loading || reading.loading) {
    return <View style={styles.center}><Text style={styles.muted}>Loading your pool…</Text></View>;
  }
  if (!device.data || !conn) {
    return (
      <View style={styles.center}>
        {device.error
          ? <LoadError error={device.error} what="your pool" hasData={false} />
          : <Text style={styles.muted}>No device is linked to this account yet.</Text>}
      </View>
    );
  }

  const { settings, status } = device.data;
  const r = reading.data;
  const ageMin = r ? readingAgeMin(now, r.sampleTs) : null;
  const stale = !conn.live || (ageMin != null && ageMin > SPEC.readingAgeMaxMin);
  const [fcLo, fcHi] = fcBand(settings.fcTargetPpm);
  const alert = topAlert(alerts.data);
  const lastDose = doses.data?.find(d => d.status === 'done');
  const forecast = doses.data?.find(d => d.reason.startsWith('preemptive_') && d.forecastNote) ?? null;
  const paused = settings.pausedDosing;

  const togglePause = () => {
    confirmAction(
      paused ? 'Resume dosing?' : 'Pause dosing?',
      paused
        ? 'The device will go back to dosing on its own.'
        : 'The device will stop adding chemicals until you resume. It keeps reading the water.',
      paused ? 'Resume' : 'Pause', () => updateSettings({ pausedDosing: !paused }), !paused,
    );
  };

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      {alert && (
        <Pressable onPress={() => router.navigate('/alerts')} accessibilityRole="button" accessibilityHint="Opens alerts">
          <AlertCard alert={alert} banner />
        </Pressable>
      )}
      {conn.banner && <Card><Text style={styles.warnText} accessibilityRole="alert">{conn.banner}</Text></Card>}
      <LoadError error={device.error ?? reading.error} what="the latest data" hasData />
      {!r && (
        <Card>
          <Text style={styles.body}>
            No readings yet. The device sends its first reading within 15 minutes of detecting water flow.
          </Text>
        </Card>
      )}
      {paused && <Card><Text style={styles.warnText}>Dosing is paused. The device is still reading the water.</Text></Card>}

      <Card title={conn.live ? 'Water' : 'Water (last known)'} right={r && (
        <Text style={[styles.muted, stale && styles.staleText]}>
          as of {clockTime(r.sampleTs)} ({ago(now, r.sampleTs)})
        </Text>
      )}>
        <View style={styles.gauges}>
          <Gauge label="Free chlorine" unit="ppm" value={r?.fc ?? null} digits={1}
            low={fcLo} high={fcHi} min={0} max={5} near={NEAR_EDGE.fc} />
          <Gauge label="pH" value={r?.ph ?? null} digits={1}
            low={settings.phTargetLow} high={settings.phTargetHigh} min={6.8} max={8.2} near={NEAR_EDGE.ph} />
        </View>
        <View style={styles.inline}>
          <Text style={styles.body}>Water {r ? fmtTempF(r.tempF) : '--'}</Text>
          <Pill text={status.flowOk ? 'Circulating' : 'No flow'} tone={status.flowOk ? 'ok' : 'warn'} />
        </View>
      </Card>

      <Pressable onPress={() => router.push('/supply')} accessibilityRole="button" accessibilityHint="Opens supply and refill">
        <Card title="Supply">
          <View style={styles.gauges}>
            {chlorine.tank && <TankCard tank={chlorine.tank} compact />}
            {acid.tank && <TankCard tank={acid.tank} compact />}
          </View>
        </Card>
      </Pressable>

      {recal && (['ph', 'fc'] as const).filter(k => needsRecalibration(recal[k])).map(k => (
        <Pressable key={k} accessibilityRole="button"
          onPress={() => router.push(k === 'ph' ? '/calibration' : '/add-test')}
          accessibilityHint={k === 'ph' ? 'Opens pH calibration' : 'Opens add test'}>
          <Card title={recal[k].level === 'replace' ? 'Replace the pH probe' : k === 'ph' ? 'Calibrate the pH probe' : 'Calibrate the chlorine sensor'}>
            {recal[k].reasons.map(r => <Text key={r} style={styles.body}>{recalReasonText(k, r)}</Text>)}
            <Text style={styles.muted}>The device keeps dosing from the sensor until you do.</Text>
          </Card>
        </Pressable>
      ))}

      {lastDose && (
        <Card title="Last dose" right={<Link href="/dose-log" style={styles.link}>Dose log</Link>}>
          <DoseRow dose={lastDose} fcTargetPpm={settings.fcTargetPpm} />
        </Card>
      )}

      {(forecast || status.forecastNote) && (
        <Card title="Forecast adjustment">
          <Text style={styles.body}>{status.forecastNote ?? forecast?.forecastNote}</Text>
        </Card>
      )}

      <View style={styles.actions}>
        <Pressable style={[styles.button, styles.primary]} onPress={() => router.push('/add-test')} accessibilityRole="button">
          <Text style={styles.primaryText}>Add test</Text>
        </Pressable>
        <Pressable style={styles.button} onPress={togglePause} accessibilityRole="button">
          <Text style={styles.buttonText}>{paused ? 'Resume dosing' : 'Pause dosing'}</Text>
        </Pressable>
      </View>
      {device.hasPendingWrites && (
        <Text style={[styles.muted, styles.centerText]}>Waiting to sync. Your change will reach the device when you are back online.</Text>
      )}

      <View style={styles.footer}>
        <Text style={styles.muted}>
          {!status.flowOk ? 'Waiting for water flow'
            : !conn.live || !r ? 'Next check: unknown while disconnected'
              : nextCheckMs(r.sampleTs) > now ? `Next check in ${countdown(nextCheckMs(r.sampleTs) - now)}` : 'Checking now…'}
        </Text>
        <Pill text={conn.label} tone={conn.tone} />
      </View>
      <Link href="/setup" style={[styles.link, styles.setupLink]}>Setup</Link>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg, gap: space.md },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl, backgroundColor: colors.bg },
  centerText: { textAlign: 'center' },
  gauges: { flexDirection: 'row', flexWrap: 'wrap', gap: space.lg }, // stacks at large text sizes
  inline: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: space.sm },
  body: { fontSize: font.body, color: colors.text, lineHeight: 21 },
  muted: { fontSize: font.small, color: colors.textMuted },
  staleText: { color: colors.warn, fontWeight: '600' },
  warnText: { fontSize: font.body, color: colors.warn, fontWeight: '600' },
  actions: { flexDirection: 'row', gap: space.md },
  button: {
    flex: 1, alignItems: 'center', paddingVertical: space.md, borderRadius: radius.sm,
    borderWidth: 1, borderColor: colors.primary, backgroundColor: colors.card,
  },
  primary: { backgroundColor: colors.primary },
  primaryText: { color: colors.primaryText, fontWeight: '600', fontSize: font.body },
  buttonText: { color: colors.primary, fontWeight: '600', fontSize: font.body },
  footer: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  link: { color: colors.primary, fontWeight: '600', fontSize: font.body },
  setupLink: { alignSelf: 'center', paddingVertical: space.sm },
});

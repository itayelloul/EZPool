import { useNetInfo } from '@react-native-community/netinfo';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { Card } from '../components/Card';
import { Button, Field, HomeOnlyNotice, Row, Segmented } from '../components/Form';
import { Pill } from '../components/Pill';
import type { TestKind, TestMethod } from '../data/types';
import { useActions, useDevice, useReadings, useTests } from '../hooks/data';
import { useHomeNetwork } from '../hooks/useHomeNetwork';
import { DAY, MIN, driftDetected, sensorAt } from '../lib/formulas';
import { needsRecalibration, recalReasonText, recalibrationCheck } from '../lib/recalibration';
import { refusalText } from '../net/local';
import { validateTest } from '../lib/validation';
import { colors, font, space } from '../theme';

const KINDS: { value: TestKind; label: string }[] = [
  { value: 'fc', label: 'Chlorine' }, { value: 'ph', label: 'pH' }, { value: 'temp', label: 'Temperature' },
];
const METHODS: { value: TestMethod; label: string }[] = [
  { value: 'strip', label: 'Test strip' }, { value: 'dpd', label: 'DPD drops' },
  { value: 'photometer', label: 'Digital photometer' }, { value: 'other', label: 'Other' },
];
const UNIT: Record<TestKind, string> = { fc: 'ppm', ph: '', temp: '°F' };
const DIGITS: Record<TestKind, number> = { fc: 1, ph: 2, temp: 0 };
const WHEN = [0, 15, 30, 60];

export default function AddTestScreen() {
  const [kind, setKind] = useState<TestKind>('fc');
  const [text, setText] = useState('');
  const [method, setMethod] = useState<TestMethod>('dpd');
  const [minutesAgo, setMinutesAgo] = useState(0);
  const [calibrate, setCalibrate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<string | null>(null);
  const readings = useReadings(DAY);
  const tests = useTests(7 * DAY);
  const device = useDevice();
  const home = useHomeNetwork();
  const { addTest } = useActions();
  const net = useNetInfo();
  const offline = net.isConnected === false || net.isInternetReachable === false;

  const { value, error } = validateTest(kind, text);
  const testTs = Date.now() - minutesAgo * MIN;
  const field = kind === 'temp' ? 'tempF' : kind;
  const sensor = sensorAt((readings.data ?? []).map(r => ({ tMs: r.sampleTs, v: r[field] })), testTs);
  const delta = value != null && sensor != null ? value - sensor : null;
  const drift = kind !== 'temp' && value != null && sensor != null ? driftDetected(kind, sensor, value) : null;
  // Would recalibration be needed once this test is logged? (the one sensor decision the app makes)
  const recal = kind !== 'temp' && value != null && device.data ? recalibrationCheck({
    kind, nowMs: Date.now(),
    tests: [...(tests.data ?? []).filter(t => t.kind === kind), { ts: testTs, value, sensorValueAtTest: sensor }],
    lastCalibrationMs: kind === 'fc' ? device.data.status.lastCalibrationFc : device.data.status.lastCalibrationPh,
  }) : null;
  const driftReason = recal?.reasons.find(r => r === 'drift' || r === 'drift_repeated');
  const recommend = recal != null && driftReason === 'drift_repeated' && needsRecalibration(recal);
  const canCalibrate = kind !== 'temp' && home.state === 'home' && value != null && sensor != null;
  // Pre-select calibration when the check says it is needed; the owner can still turn it off.
  useEffect(() => { if (recommend && canCalibrate) setCalibrate(true); }, [recommend, canCalibrate]);
  const fmt = (v: number) => `${v.toFixed(DIGITS[kind])}${UNIT[kind] ? ` ${UNIT[kind]}` : ''}`;

  async function save() {
    if (value == null) return;
    setBusy(true);
    let calibrated = false;
    let message: string | null = null;
    try {
      if (calibrate && canCalibrate && home.device) {
        // Send the test as measured; the device works out its own correction to match it.
        const r = await home.device.matchTest({ kind, test: value, testTs, sensorAtTest: sensor, method });
        calibrated = r.accepted;
        message = r.accepted ? 'The sensor was calibrated to your result.' : r.reasons.map(refusalText).join(' ');
      }
    } catch {
      message = 'The controller did not answer, so the sensor was not calibrated. Your test is still saved.';
    }
    await addTest({ ts: testTs, kind, value, method, sensorValueAtTest: sensor, delta, calibrated });
    setBusy(false);
    if (message && !calibrated) { setOutcome(`Test saved. ${message}`); return; }
    if (offline) { setOutcome('Test saved on this phone. It will sync when you are back online.'); return; }
    router.back();
  }

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Card title="Your test">
          <Segmented label="What did you test?" value={kind} options={KINDS}
            onChange={k => { setKind(k); setText(''); setCalibrate(false); setOutcome(null); }} />
          <Field label={`Result${UNIT[kind] ? ` (${UNIT[kind]})` : ''}`} value={text} onChangeText={t => { setText(t); setOutcome(null); }}
            keyboardType="decimal-pad" placeholder={kind === 'fc' ? 'e.g. 2.0' : kind === 'ph' ? 'e.g. 7.5' : 'e.g. 82'}
            error={text ? error : null} />
          <Segmented label="Method" value={method} options={METHODS} onChange={setMethod} />
          <Segmented label="When" value={String(minutesAgo)}
            options={WHEN.map(m => ({ value: String(m), label: m === 0 ? 'Just now' : `${m} min ago` }))}
            onChange={v => setMinutesAgo(Number(v))} />
        </Card>

        <Card title="Compared with the sensor">
          {sensor == null ? (
            <Text style={styles.muted}>No sensor reading within 30 minutes of this test, so there is nothing to compare.</Text>
          ) : (
            <>
              <Row label="Sensor at that time"><Text style={styles.value}>{fmt(sensor)}</Text></Row>
              {delta != null && (
                <Row label="Difference">
                  <Text style={styles.value}>{delta >= 0 ? '+' : '−'}{fmt(Math.abs(delta))}</Text>
                </Row>
              )}
              {drift != null && (
                <Pill text={drift ? `Outside tolerance (±${kind === 'fc' ? '0.5 ppm' : '0.1'})` : 'Within tolerance'}
                  tone={drift ? 'warn' : 'ok'} />
              )}
              {driftReason && <Text style={styles.muted}>{recalReasonText(kind as 'fc' | 'ph', driftReason)}</Text>}
            </>
          )}
          <Text style={styles.muted}>Your result is always saved and shown on the Trends charts.</Text>
        </Card>

        {kind !== 'temp' && (
          <Card title="Calibrate">
            {recommend && <Pill text="Recalibration recommended" tone="warn" />}
            <HomeOnlyNotice state={home.state} what="Sensor calibration" onRetry={home.recheck} />
            <Row label="Calibrate sensor to this result">
              <Switch value={calibrate && canCalibrate} onValueChange={setCalibrate} disabled={!canCalibrate}
                accessibilityLabel="Calibrate sensor to this result" />
            </Row>
            <Text style={styles.muted}>
              Sends your result to the controller, which adjusts its {kind === 'fc' ? 'chlorine' : 'pH'} readings to match it.
              {kind === 'ph' ? ' The two-buffer calibration on the Calibration screen is more accurate.' : ''}
            </Text>
          </Card>
        )}

        {outcome && <Card><Text style={styles.body}>{outcome}</Text></Card>}
        <View style={styles.actions}>
          {outcome
            ? <Button title="Done" onPress={() => router.back()} />
            : <Button title="Save test" onPress={save} disabled={value == null} busy={busy} />}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg, gap: space.md, paddingBottom: space.xl * 2 },
  muted: { fontSize: font.small, color: colors.textMuted, lineHeight: 18 },
  body: { fontSize: font.body, color: colors.text, lineHeight: 21 },
  value: { fontSize: font.body, fontWeight: '600', color: colors.text, fontVariant: ['tabular-nums'] },
  actions: { gap: space.sm },
});

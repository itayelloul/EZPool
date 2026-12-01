import { useNetInfo } from '@react-native-community/netinfo';
import { router } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { Card } from '../components/Card';
import { Button, Field, NearbyOnlyNotice, Row, Segmented } from '../components/Form';
import { Pill } from '../components/Pill';
import type { TestKind, TestMethod } from '../data/types';
import { useActions, useReadings } from '../hooks/data';
import { useNearbyController } from '../hooks/useNearbyController';
import { DAY, MIN, driftDetected, sensorAt } from '../lib/formulas';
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
  const nearby = useNearbyController();
  const { addTest } = useActions();
  const net = useNetInfo();
  const offline = net.isConnected === false || net.isInternetReachable === false;

  const { value, error } = validateTest(kind, text);
  const testTs = Date.now() - minutesAgo * MIN;
  const field = kind === 'temp' ? 'tempF' : kind;
  const sensor = sensorAt((readings.data ?? []).flatMap(r => { const v = r[field]; return v == null ? [] : [{ tMs: r.sampleTs, v }]; }), testTs);
  const delta = value != null && sensor != null ? value - sensor : null;
  const drift = kind !== 'temp' && value != null && sensor != null ? driftDetected(kind, sensor, value) : null;
  // The Bluetooth controller corrects chlorine from a test (CALCL) against its current reading, so only a test taken just
  // now; its pH is calibrated with the two buffers instead.
  const calibratable = kind === 'fc' || (kind === 'ph' && !nearby.bluetooth);
  const canCalibrate = calibratable && nearby.state === 'connected' && value != null && sensor != null
    && (!nearby.bluetooth || minutesAgo === 0);
  const fmt = (v: number) => `${v.toFixed(DIGITS[kind])}${UNIT[kind] ? ` ${UNIT[kind]}` : ''}`;

  async function save() {
    if (value == null) return;
    setBusy(true);
    let calibrated = false;
    let message: string | null = null;
    try {
      if (calibrate && canCalibrate && nearby.device) {
        const r = kind === 'fc'
          ? await nearby.device.calFc({ mode: 'onepoint', test: value })
          : await nearby.device.calPh({ step: 'onepoint', test: value });
        calibrated = r.accepted;
        message = r.accepted ? (r.message ?? 'The sensor was calibrated to your result.') : r.reasons.map(refusalText).join(' ');
      }
    } catch {
      message = 'The controller did not answer, so the sensor was not calibrated. Your test is still saved.';
    }
    await addTest({ ts: testTs, kind, value, method, sensorValueAtTest: sensor, delta, calibrated });
    setBusy(false);
    if (message && !calibrated) { setOutcome(`Test saved. ${message}`); return; }
    if (offline && !nearby.bluetooth) { setOutcome('Test saved on this phone. It will sync when you are back online.'); return; }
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
              {drift && <Text style={styles.muted}>Retest with a fresh sample. If it still differs, calibrate the sensor.</Text>}
            </>
          )}
          <Text style={styles.muted}>Your result is always saved and shown on the Trends charts.</Text>
        </Card>

        {kind === 'ph' && nearby.bluetooth && (
          <Card title="Calibrate">
            <Text style={styles.muted}>
              This controller calibrates pH with the two buffers, not a single test (Setup, then Sensor calibration).
            </Text>
          </Card>
        )}
        {calibratable && (
          <Card title="Calibrate">
            <NearbyOnlyNotice state={nearby.state} what="Sensor calibration" onConnect={nearby.connect} />
            <Row label="Calibrate sensor to this result">
              <Switch value={calibrate && canCalibrate} onValueChange={setCalibrate} disabled={!canCalibrate}
                accessibilityLabel="Calibrate sensor to this result" />
            </Row>
            {kind === 'ph' && (
              <Text style={styles.muted}>
                This shifts the pH reading to match your test. The two-buffer calibration on the Calibration screen is more accurate.
              </Text>
            )}
            {kind === 'fc' && nearby.bluetooth && (
              <Text style={styles.muted}>
                The controller shifts every chlorine reading so its current one matches your result, so use a test you took just
                now with a DPD kit or photometer. It refuses a correction over 2 ppm: clean or replace the sensor instead.
              </Text>
            )}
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

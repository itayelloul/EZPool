import { Link } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Card } from '../components/Card';
import { Button, NearbyOnlyNotice, Row } from '../components/Form';
import { Pill } from '../components/Pill';
import { useActions, useDevice } from '../hooks/data';
import { useNearbyController } from '../hooks/useNearbyController';
import type { DeviceStatus } from '../data/types';
import type { BleLocalDevice } from '../net/bleLocal';
import { calibrationDue, isStable, probeHealth } from '../lib/calibration';
import { confirmAction } from '../lib/confirm';
import { shortDate } from '../lib/display';
import { classifyPhBuffer, fToC, phFromVoltage, phProbeLife, phSlopeEfficiency } from '../lib/formulas';
import { refusalText, type LocalStatus } from '../net/local';
import { colors, font, space } from '../theme';

type Step = 'intro' | 'rinse' | 'buffer7' | 'buffer4' | 'save' | 'done';
const POLL_MS = 2000;
const STEPS: Step[] = ['intro', 'rinse', 'buffer7', 'buffer4', 'save', 'done'];

export default function CalibrationScreen() {
  const device = useDevice();
  const nearby = useNearbyController();
  const { updateProbe } = useActions();
  const [step, setStep] = useState<Step>('intro');
  const [live, setLive] = useState<LocalStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ v7: number; v4: number; eff: number } | null>(null);
  const captured = useRef<{ v7?: number; v4?: number }>({});
  const samples = useRef<{ tMs: number; mv: number }[]>([]);
  const local = nearby.device;

  // Live reading every 2 s while the wizard is open: local only, not a user refresh (Section 5.7).
  const polling = step !== 'intro' && step !== 'done' && !!local;
  useEffect(() => {
    if (!polling || !local) return;
    let alive = true;
    const poll = async () => {
      try {
        const s = await local.status();
        if (!alive) return;
        setLive(s);
        if (s.phMv != null) samples.current = [...samples.current, { tMs: Date.now(), mv: s.phMv }].slice(-20);
      } catch { if (alive) setError('Lost contact with the controller. Calibration is paused.'); }
    };
    poll();
    const t = setInterval(poll, POLL_MS);
    return () => { alive = false; clearInterval(t); };
  }, [polling, local]);

  // Leaving the screen mid-wizard tells the device to discard the partial calibration.
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(() => () => {
    if (local && stepRef.current !== 'intro' && stepRef.current !== 'done') local.calPh({ step: 'cancel' }).catch(() => {});
  }, [local]);

  async function send(req: Parameters<NonNullable<typeof local>['calPh']>[0]) {
    if (!local) return null;
    setBusy(true); setError(null);
    try {
      const r = await local.calPh(req);
      if (!r.accepted) setError(r.reasons.map(refusalText).join(' '));
      return r.accepted ? r : null;
    } catch {
      setError('The controller did not answer. Check you are still connected over Bluetooth.');
      return null;
    } finally { setBusy(false); }
  }

  async function go(next: Step) {
    samples.current = [];
    if (next === 'rinse' && !(await send({ step: 'enter' }))) return;
    if ((next === 'buffer7' || next === 'buffer4') && !(await send({ step: next }))) return;
    setStep(next);
  }

  async function capture(buffer: 'buffer7' | 'buffer4') {
    setNote(null);
    const r = await send({ step: buffer, capture: true });
    if (!r) return;
    if (r.message) setNote(r.message);
    if (buffer === 'buffer7') { captured.current.v7 = r.v7; await go('buffer4'); } else { captured.current.v4 = r.v4; setStep('save'); }
  }

  async function save() {
    const r = await send({ step: 'save' });
    if (!r) return;
    const v7 = r.v7 ?? captured.current.v7!, v4 = r.v4 ?? captured.current.v4!;
    const tempC = live?.tempF != null ? fToC(live.tempF) : 25;
    setResult({ v7, v4, eff: phSlopeEfficiency(v7, v4, tempC) });
    setStep('done');
  }

  async function cancel() {
    await send({ step: 'cancel' });
    setStep('intro'); setResult(null); setNote(null); captured.current = {};
  }

  const status = device.data?.status;
  const probe = device.data?.probe;
  const life = probe ? phProbeLife(probe.phInstalled, Date.now()) : null;
  const mv = live?.phMv ?? null;
  const expected = step === 'buffer7' ? 7 : step === 'buffer4' ? 4 : null;
  const matches = mv != null && expected != null && classifyPhBuffer(mv) === expected;
  const stable = isStable(samples.current, Date.now());
  const due = calibrationDue(status?.lastCalibrationPh, Date.now());

  const newProbe = () => confirmAction('New pH probe installed?', 'This restarts the 6 month probe life. Calibrate the new probe next.',
    'Yes, new probe', () => updateProbe({ phInstalled: Date.now() }));

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Card title="pH probe">
        <Row label="Last calibrated">
          <Text style={styles.value}>{status?.lastCalibrationPh ? shortDate(status.lastCalibrationPh) : 'Never'}</Text>
        </Row>
        {due && <Pill text="Calibration due (monthly)" tone="warn" />}
        {life && (
          <Row label="Probe age">
            <Text style={styles.value}>{Math.min(6, life.used * 6).toFixed(1)} of 6 months used</Text>
          </Row>
        )}
        {life && life.used >= 1 && <Pill text={`Replace probe (due ${shortDate(life.dueMs)})`} tone="bad" />}
        <Button title="I installed a new probe" kind="secondary" onPress={newProbe} />
      </Card>

      <NearbyOnlyNotice state={nearby.state} what="Calibration" onConnect={nearby.connect} />

      {nearby.state === 'connected' && (
        <Card title={`Calibrate pH · step ${Math.min(STEPS.indexOf(step) + 1, 5)} of 5`}>
          {step === 'intro' && (
            <>
              <Text style={styles.body}>
                You need pH 7.0 and pH 4.0 buffer solutions, a cup of clean water and about 5 minutes. Dosing pauses during
                calibration and resumes when you finish or cancel.
              </Text>
              <Button title="Start" onPress={() => go('rinse')} busy={busy} />
            </>
          )}
          {step === 'rinse' && (
            <>
              <Text style={styles.body}>Take the probe out of the sensor pod, rinse it in clean water and gently shake it dry.</Text>
              <Button title="Probe is rinsed" onPress={() => go('buffer7')} busy={busy} />
            </>
          )}
          {(step === 'buffer7' || step === 'buffer4') && (
            <>
              <Text style={styles.body}>
                {step === 'buffer4' ? 'Rinse the probe again, then put' : 'Put'} it in the pH {expected}.0 buffer and wait for
                the reading to settle.
              </Text>
              {nearby.bluetooth ? (
                <>
                  <LivePh ph={live?.ph ?? null} />
                  <Text style={styles.muted}>
                    The reading updates every 15 s. Wait about a minute in the buffer, then capture. The controller averages the
                    probe for 2 seconds and warns if it was still moving or does not look like this buffer.
                  </Text>
                  <Button title={`Capture pH ${expected}.0`} onPress={() => capture(step)} busy={busy} />
                </>
              ) : (
                <>
                  <LiveReading mv={mv} />
                  <Pill tone={matches && stable ? 'ok' : 'neutral'}
                    text={mv == null ? 'Waiting for a reading…' : !matches ? `Not reading like pH ${expected}.0 yet`
                      : stable ? 'Stable. Ready to capture' : 'Settling…'} />
                  <Button title={`Capture pH ${expected}.0`} onPress={() => capture(step)} disabled={!matches || !stable} busy={busy} />
                </>
              )}
            </>
          )}
          {step === 'save' && (
            <>
              <Text style={styles.body}>Both buffers captured. Save to store the calibration on the controller.</Text>
              <Button title="Save calibration" onPress={save} busy={busy} />
            </>
          )}
          {step === 'done' && result && (
            <>
              <Text style={styles.body}>Calibration saved. Put the probe back in the sensor pod.</Text>
              <Pill text={probeHealth(result.eff).ok ? 'Probe healthy' : 'Replace probe'} tone={probeHealth(result.eff).ok ? 'ok' : 'bad'} />
              <Text style={styles.muted}>{probeHealth(result.eff).text}</Text>
              <Button title="Done" kind="secondary" onPress={() => { setStep('intro'); setResult(null); }} />
            </>
          )}
          {note && <Text style={styles.warn} accessibilityLiveRegion="polite">{note}</Text>}
          {error && <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text>}
          {nearby.bluetooth && step !== 'intro' && step !== 'done' && (
            <Text style={styles.muted}>Each buffer is saved on the controller as soon as it is captured. Cancel resumes dosing.</Text>
          )}
          {step !== 'intro' && step !== 'done' && <Button title="Cancel calibration" kind="secondary" onPress={cancel} />}
        </Card>
      )}
      <Text style={styles.muted}>Calibrate pH monthly. The probe lasts about 6 months.</Text>

      <ChlorineSensor status={status} />
    </ScrollView>
  );
}

/** Chlorine is corrected from one test kit result (Add test); the Bluetooth controller can also remove the correction. */
function ChlorineSensor({ status }: { status: DeviceStatus | undefined }) {
  const nearby = useNearbyController();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const offset = status?.fcOffsetPpm;
  const device = nearby.bluetooth ? (nearby.device as BleLocalDevice | null) : null;

  const reset = () => confirmAction('Remove the chlorine correction?', 'The sensor goes back to its factory calibration.',
    'Remove', async () => {
      if (!device) return;
      setBusy(true); setMessage(null);
      try {
        const r = await device.resetFc();
        setMessage(r.accepted ? (r.message ?? 'Removed.') : r.reasons.map(refusalText).join(' '));
      } catch {
        setMessage('The controller did not answer. Check you are still connected over Bluetooth.');
      } finally { setBusy(false); }
    });

  return (
    <Card title="Chlorine sensor">
      <Row label="Last corrected">
        <Text style={styles.value}>{status?.lastCalibrationFc ? shortDate(status.lastCalibrationFc) : 'Never'}</Text>
      </Row>
      {offset != null && offset !== 0 && (
        <Row label="Correction"><Text style={styles.value}>{offset > 0 ? '+' : '−'}{Math.abs(offset).toFixed(2)} ppm</Text></Row>
      )}
      <Text style={styles.muted}>
        The sensor is calibrated at the factory. If it disagrees with your test kit, test the water, then add the result as a
        chlorine test and turn on &ldquo;Calibrate sensor to this result&rdquo;.
      </Text>
      <Link href="/add-test" style={styles.link} accessibilityRole="link">Add a chlorine test</Link>
      {nearby.bluetooth && offset != null && offset !== 0 && (
        <Button title="Remove correction" kind="secondary" onPress={reset} busy={busy} disabled={!device} />
      )}
      {message && <Text style={styles.body} accessibilityLiveRegion="polite">{message}</Text>}
    </Card>
  );
}

function LiveReading({ mv }: { mv: number | null }) {
  return (
    <View style={styles.live} accessible accessibilityLiveRegion="polite"
      accessibilityLabel={mv == null ? 'No reading' : `Probe reads pH ${phFromVoltage(mv).toFixed(2)}, ${mv} millivolts`}>
      <Text style={styles.liveValue}>{mv == null ? '--' : phFromVoltage(mv).toFixed(2)}</Text>
      <Text style={styles.muted}>{mv == null ? '' : `${mv} mV`}</Text>
    </View>
  );
}

/** Bluetooth: the firmware reports pH, not probe voltage. */
function LivePh({ ph }: { ph: number | null }) {
  return (
    <View style={styles.live} accessible accessibilityLiveRegion="polite"
      accessibilityLabel={ph == null ? 'No reading' : `Probe reads pH ${ph.toFixed(2)}`}>
      <Text style={styles.liveValue}>{ph == null ? '--' : ph.toFixed(2)}</Text>
      <Text style={styles.muted}>with the current calibration</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg, gap: space.md },
  body: { fontSize: font.body, color: colors.text, lineHeight: 21 },
  muted: { fontSize: font.small, color: colors.textMuted, lineHeight: 18 },
  value: { fontSize: font.body, fontWeight: '600', color: colors.text },
  error: { fontSize: font.body, color: colors.bad },
  warn: { fontSize: font.body, color: colors.warn },
  live: { alignItems: 'center', paddingVertical: space.sm },
  link: { color: colors.primary, fontWeight: '600', fontSize: font.body, paddingTop: space.sm },
  liveValue: { fontSize: font.big, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] },
});

import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Card } from '../components/Card';
import { Button, HomeOnlyNotice, Row } from '../components/Form';
import { Pill } from '../components/Pill';
import { useActions, useDevice, useTests } from '../hooks/data';
import { useHomeNetwork } from '../hooks/useHomeNetwork';
import { confirmAction } from '../lib/confirm';
import { shortDate } from '../lib/display';
import { DAY, phProbeLife } from '../lib/formulas';
import { recalReasonText, recalibrationCheck, slopeHealth } from '../lib/recalibration';
import { refusalText, type LocalStatus } from '../net/local';
import { colors, font, space } from '../theme';

type Step = 'intro' | 'rinse' | 'buffer7' | 'buffer4' | 'save' | 'done';
const POLL_MS = 2000;
const STEPS: Step[] = ['intro', 'rinse', 'buffer7', 'buffer4', 'save', 'done'];

export default function CalibrationScreen() {
  const device = useDevice();
  const home = useHomeNetwork();
  const { updateProbe } = useActions();
  const [step, setStep] = useState<Step>('intro');
  const [live, setLive] = useState<LocalStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ slopePct: number | null } | null>(null);
  const tests = useTests(7 * DAY);
  const local = home.device;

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
      setError('The controller did not answer. Check you are on your home Wi-Fi.');
      return null;
    } finally { setBusy(false); }
  }

  async function go(next: Step) {
    if (next === 'rinse' && !(await send({ step: 'enter' }))) return;
    if ((next === 'buffer7' || next === 'buffer4') && !(await send({ step: next }))) return;
    setStep(next);
  }

  async function capture(buffer: 'buffer7' | 'buffer4') {
    const r = await send({ step: buffer, capture: true });
    if (!r) return;
    if (buffer === 'buffer7') await go('buffer4'); else setStep('save');
  }

  async function save() {
    const r = await send({ step: 'save' });
    if (!r) return;
    // The device computes the electrode slope; the app only judges whether it is healthy.
    setResult({ slopePct: r.slopePct ?? null });
    setStep('done');
  }

  async function cancel() {
    await send({ step: 'cancel' });
    setStep('intro'); setResult(null);
  }

  const status = device.data?.status;
  const probe = device.data?.probe;
  const life = probe ? phProbeLife(probe.phInstalled, Date.now()) : null;
  const expected = step === 'buffer7' ? 7 : step === 'buffer4' ? 4 : null;
  // Buffer match and settling are judged by the device (status.phCalState).
  const calState = live?.phCalStep === step ? live.phCalState : null;
  const recal = status && probe ? recalibrationCheck({
    kind: 'ph', nowMs: Date.now(), tests: (tests.data ?? []).filter(t => t.kind === 'ph'),
    lastCalibrationMs: status.lastCalibrationPh, phSlopePct: status.phSlopePct, phInstalledMs: probe.phInstalled,
  }) : null;
  const health = result?.slopePct != null ? slopeHealth(result.slopePct) : null;

  const newProbe = () => confirmAction('New pH probe installed?', 'This restarts the 6 month probe life. Calibrate the new probe next.',
    'Yes, new probe', () => updateProbe({ phInstalled: Date.now() }));

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Card title="pH probe">
        <Row label="Last calibrated">
          <Text style={styles.value}>{status?.lastCalibrationPh ? shortDate(status.lastCalibrationPh) : 'Never'}</Text>
        </Row>
        {status?.phSlopePct != null && (
          <Row label="Probe response"><Text style={styles.value}>{Math.round(status.phSlopePct)}% of ideal</Text></Row>
        )}
        {recal && recal.level !== 'ok' && (
          <>
            <Pill tone={recal.level === 'replace' ? 'bad' : 'warn'}
              text={recal.level === 'replace' ? 'Replace probe' : recal.level === 'retest' ? 'Retest recommended' : 'Calibration due'} />
            {recal.reasons.map(r => <Text key={r} style={styles.muted}>{recalReasonText('ph', r)}</Text>)}
          </>
        )}
        {life && (
          <Row label="Probe age">
            <Text style={styles.value}>{Math.min(6, life.used * 6).toFixed(1)} of 6 months used</Text>
          </Row>
        )}
        {life && life.used >= 1 && <Text style={styles.muted}>Replacement was due {shortDate(life.dueMs)}.</Text>}
        <Button title="I installed a new probe" kind="secondary" onPress={newProbe} />
      </Card>

      <HomeOnlyNotice state={home.state} what="Calibration" onRetry={home.recheck} />

      {home.state === 'home' && (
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
              <LiveReading ph={live?.ph ?? null} mv={live?.phMv ?? null} />
              <Pill tone={calState === 'ready' ? 'ok' : 'neutral'}
                text={calState == null ? 'Waiting for a reading…' : calState === 'buffer_mismatch' ? `Not reading like pH ${expected}.0 yet`
                  : calState === 'ready' ? 'Stable. Ready to capture' : 'Settling…'} />
              <Button title={`Capture pH ${expected}.0`} onPress={() => capture(step)} disabled={calState !== 'ready'} busy={busy} />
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
              {health && <Pill text={health.ok ? 'Probe healthy' : 'Replace probe'} tone={health.ok ? 'ok' : 'bad'} />}
              {health && <Text style={styles.muted}>{health.text}</Text>}
              <Button title="Done" kind="secondary" onPress={() => { setStep('intro'); setResult(null); }} />
            </>
          )}
          {error && <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text>}
          {step !== 'intro' && step !== 'done' && <Button title="Cancel calibration" kind="secondary" onPress={cancel} />}
        </Card>
      )}
      <Text style={styles.muted}>Calibrate monthly. The probe lasts about 6 months.</Text>
    </ScrollView>
  );
}

/** The pH the device reads (it converts the probe voltage itself); millivolts shown for reference. */
function LiveReading({ ph, mv }: { ph: number | null; mv: number | null }) {
  return (
    <View style={styles.live} accessible accessibilityLiveRegion="polite"
      accessibilityLabel={ph == null ? 'No reading' : `Probe reads pH ${ph.toFixed(2)}${mv != null ? `, ${mv} millivolts` : ''}`}>
      <Text style={styles.liveValue}>{ph == null ? '--' : ph.toFixed(2)}</Text>
      <Text style={styles.muted}>{mv == null ? '' : `${mv} mV`}</Text>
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
  live: { alignItems: 'center', paddingVertical: space.sm },
  liveValue: { fontSize: font.big, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] },
});

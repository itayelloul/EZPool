import { Link } from 'expo-router';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Share, StyleSheet, Switch, Text, View } from 'react-native';
import { Card } from '../components/Card';
import { Button, Field, NearbyOnlyNotice, Row, Segmented } from '../components/Form';
import { Pill } from '../components/Pill';
import { useData } from '../data/DataProvider';
import type { Chem, DeviceSettings, DeviceStatus, Surface } from '../data/types';
import { useActions, useDevice, useDoses, useLatestReading } from '../hooks/data';
import { useBle } from '../hooks/useBle';
import { useNearbyController } from '../hooks/useNearbyController';
import { useNow } from '../hooks/useNow';
import { INSTRUMENT, exportTimingLog } from '../instrumentation/timing';
import { confirmAction } from '../lib/confirm';
import { ago } from '../lib/display';
import { fmtFlOz } from '../lib/format';
import { SPEC, defaultPumpGpm } from '../lib/formulas';
import { BLE_DOSE, previewBleManualDose, previewManualDose } from '../lib/manualDose';
import { parseNumber, validateSettings } from '../lib/validation';
import { refusalText } from '../net/local';
import type { BleLocalDevice } from '../net/bleLocal';
import { colors, font, space } from '../theme';

const SURFACES: { value: Surface; label: string }[] = [
  { value: 'plaster', label: 'Plaster' }, { value: 'vinyl', label: 'Vinyl' }, { value: 'fiberglass', label: 'Fiberglass' },
  { value: 'pebble', label: 'Pebble' }, { value: 'other', label: 'Other' },
];
type NumKey = 'poolGal' | 'fcTargetPpm' | 'phTargetLow' | 'phTargetHigh' | 'dailyChlorineLimitMl' | 'pumpGpm' | 'capacityGal'
  | 'clPct' | 'acidPct';
const NUM_KEYS: NumKey[] = ['poolGal', 'fcTargetPpm', 'phTargetLow', 'phTargetHigh', 'dailyChlorineLimitMl', 'pumpGpm', 'capacityGal'];
/** The Bluetooth firmware doses from the strengths and has no daily limit, mixing model or tanks to track. */
const BLE_KEYS: NumKey[] = ['poolGal', 'clPct', 'acidPct', 'fcTargetPpm', 'phTargetLow', 'phTargetHigh'];
const OPTIONAL: NumKey[] = ['pumpGpm'];

export default function SetupScreen() {
  const device = useDevice();
  const ble = useBle();
  const { updateSettings } = useActions();
  const settings = device.data?.settings;
  const [form, setForm] = useState<Record<NumKey, string> | null>(null);
  const [surface, setSurface] = useState<Surface>('plaster');
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const keys = ble ? BLE_KEYS : NUM_KEYS;

  useEffect(() => {
    if (!settings || form) return;
    setForm(Object.fromEntries(keys.map(k => [k, settings[k] != null ? String(settings[k]) : ''])) as Record<NumKey, string>);
    setSurface(settings.surface);
  }, [settings, form, keys]);

  if (!device.data || !settings || !form) {
    return <View style={styles.center}><Text style={styles.muted}>{device.loading ? 'Loading…' : 'No device linked.'}</Text></View>;
  }

  const patch: Partial<DeviceSettings> = { surface };
  const parseErrors: Partial<Record<NumKey, string>> = {};
  for (const k of keys) {
    if (!form[k].trim() && OPTIONAL.includes(k)) continue;
    const v = parseNumber(form[k]);
    if (v == null) parseErrors[k] = 'Enter a number.'; else patch[k] = v;
  }
  const check = validateSettings(patch);
  const errors = { ...check.errors, ...parseErrors };
  const { status } = device.data;
  const dirty = surface !== settings.surface || keys.some(k => patch[k] !== settings[k] && !(patch[k] == null && settings[k] == null));
  const needsSend = status.settingsOnDevice === false; // the Bluetooth controller has none saved yet
  const set = (k: NumKey) => (t: string) => { setForm({ ...form, [k]: t }); setSaved(false); };

  async function save() {
    setSaveError(null);
    try {
      await updateSettings(ble ? patch : { ...patch, pumpGpm: patch.pumpGpm });
      setSaved(true);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    }
  }
  const setPaused = (v: boolean) => {
    setSaveError(null);
    updateSettings({ pausedDosing: v }).catch((e: Error) => setSaveError(e.message));
  };

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Card title="Dosing">
          <Row label="Pause dosing">
            <Switch value={settings.pausedDosing} onValueChange={setPaused} accessibilityLabel="Pause dosing" />
          </Row>
          <Text style={styles.muted}>
            {ble ? 'Sent to the controller over Bluetooth.' : 'Works from anywhere.'} The device keeps reading the water while paused.
          </Text>
        </Card>

        <Card title="Pool">
          <Field label="Pool volume (gallons)" value={form.poolGal} onChangeText={set('poolGal')} keyboardType="number-pad"
            error={errors.poolGal} warning={check.warnings.poolGal} />
          <Segmented label="Surface" value={surface} options={SURFACES} onChange={v => { setSurface(v); setSaved(false); }} />
          {!ble && (
            <Field label="Pool pump flow (gpm, optional)" value={form.pumpGpm} onChangeText={set('pumpGpm')} keyboardType="decimal-pad"
              error={errors.pumpGpm}
              hint={`Improves the mixing estimate. If empty the device assumes ${Math.round(defaultPumpGpm(patch.poolGal ?? settings.poolGal))} gpm (8 hour turnover).`} />
          )}
          {ble && (
            <>
              <Field label="Chlorine strength (%)" value={form.clPct} onChangeText={set('clPct')} keyboardType="decimal-pad"
                error={errors.clPct} hint="From the label, e.g. 8.25 for household bleach." />
              <Field label="Acid strength (%)" value={form.acidPct} onChangeText={set('acidPct')} keyboardType="decimal-pad"
                error={errors.acidPct} hint="From the label, e.g. 5 for vinegar." />
            </>
          )}
          {!ble && (
            <Field label="Chlorine tank size (gallons)" value={form.capacityGal} onChangeText={set('capacityGal')} keyboardType="decimal-pad"
              error={errors.capacityGal} />
          )}
        </Card>

        <Card title="Targets">
          <Field label="Chlorine target (ppm)" value={form.fcTargetPpm} onChangeText={set('fcTargetPpm')} keyboardType="decimal-pad"
            error={errors.fcTargetPpm} hint="1 to 3 ppm. The default is 2.0." />
          <View style={styles.row}>
            <View style={styles.flex}><Field label="pH low" value={form.phTargetLow} onChangeText={set('phTargetLow')} keyboardType="decimal-pad" error={errors.phTargetLow} /></View>
            <View style={styles.flex}><Field label="pH high" value={form.phTargetHigh} onChangeText={set('phTargetHigh')} keyboardType="decimal-pad" /></View>
          </View>
          {!ble && (
            <Field label="Daily chlorine limit (mL)" value={form.dailyChlorineLimitMl} onChangeText={set('dailyChlorineLimitMl')}
              keyboardType="number-pad" error={errors.dailyChlorineLimitMl}
              hint={patch.dailyChlorineLimitMl ? `${fmtFlOz(patch.dailyChlorineLimitMl)} a day at most.` : undefined} />
          )}
          {needsSend && <Text style={styles.warn}>The controller has no settings yet, so it is not dosing. Send these to start.</Text>}
          <Button title={needsSend ? 'Send settings to controller' : saved && !dirty ? 'Saved' : 'Save settings'} onPress={save}
            disabled={(!dirty && !needsSend) || Object.keys(errors).length > 0} />
          {saveError && <Text style={styles.error} accessibilityLiveRegion="polite">{saveError}</Text>}
          {ble && <Text style={styles.muted}>Pool size, strengths and targets are saved on the controller, so you need to be connected.</Text>}
          {device.hasPendingWrites && <Text style={styles.muted}>Waiting to sync. The device gets the change when you are back online.</Text>}
        </Card>

        <ManualDose settings={settings} status={status} bluetooth={!!ble} />
        {ble && <PrimePump />}

        <Card title="Sensors and controller">
          <Row label="Chlorine sensor"><Pill text={status.fcSensorOk ? 'OK' : 'Fault'} tone={status.fcSensorOk ? 'ok' : 'bad'} /></Row>
          <Row label="pH probe"><Pill text={status.phSensorOk ? 'OK' : 'Fault'} tone={status.phSensorOk ? 'ok' : 'bad'} /></Row>
          {status.tempSensorOk != null && (
            <Row label="Temperature sensor">
              <Pill text={status.tempSensorOk ? 'OK' : 'Fault'} tone={status.tempSensorOk ? 'ok' : 'warn'} />
            </Row>
          )}
          <Row label="Dosing state"><Text style={styles.value}>{status.dosingState}</Text></Row>
          <Row label="Last heard from">
            <Text style={styles.value}>{status.lastSeen ? ago(Date.now(), status.lastSeen) : 'Never'}</Text>
          </Row>
          {ble && (
            <>
              <Row label="Bluetooth"><Text style={styles.value}>{ble.link === 'connected' ? 'Connected' : ble.link === 'connecting' ? 'Connecting…' : 'Not connected'}</Text></Row>
              <Row label="Module"><Text style={styles.value}>{ble.moduleName ?? 'Not paired yet'}</Text></Row>
            </>
          )}
          <Row label="Firmware"><Text style={styles.value}>{device.data.fwVersion}</Text></Row>
          <Link href="/calibration" style={styles.link} accessibilityRole="link">Sensor calibration</Link>
        </Card>

        <Diagnostics />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function ManualDose({ settings, status, bluetooth }: { settings: DeviceSettings; status: DeviceStatus; bluetooth: boolean }) {
  const nearby = useNearbyController();
  const reading = useLatestReading();
  const doses = useDoses('all', 100);
  const now = useNow(5000);
  const [chem, setChem] = useState<Chem>('chlorine');
  const [mlText, setMlText] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);
  const ml = parseNumber(mlText);
  const ready = ml != null && ml > 0 && !reading.loading && !doses.loading;
  const common = { chem, ml: ml ?? 0, settings, fc: reading.data?.fc ?? null, doses: doses.data ?? [], nowMs: now, nearby: nearby.state === 'connected' };
  const preview = !ready ? null : bluetooth
    ? previewBleManualDose({ ...common, ph: reading.data?.ph ?? null, settingsOnDevice: status.settingsOnDevice !== false })
    : previewManualDose({ ...common, flowOk: status.flowOk });

  async function send() {
    if (!nearby.device || ml == null) return;
    setBusy(true); setAnswer(null);
    try {
      const r = await nearby.device.dose({ chem, ml });
      setAnswer(r.accepted ? (r.message ?? 'The device accepted the dose.') : `The device refused: ${r.reasons.map(refusalText).join(' ')}`);
      if (r.accepted) setMlText('');
    } catch {
      // Over Bluetooth a lost reply does not mean the pump did not start, so never say "nothing was dosed" or retry.
      setAnswer(bluetooth
        ? 'The controller did not answer. Check the dose log before trying again: the dose may have started.'
        : 'The controller did not answer, so nothing was dosed.');
    } finally { setBusy(false); }
  }

  return (
    <Card title="Manual dose">
      <NearbyOnlyNotice state={nearby.state} what="Manual doses" onConnect={nearby.connect} />
      <Segmented value={chem} options={[{ value: 'chlorine', label: 'Chlorine' }, { value: 'acid', label: 'Acid' }]}
        onChange={c => { setChem(c); setAnswer(null); }} />
      <Field label="Amount (mL)" value={mlText} onChangeText={t => { setMlText(t); setAnswer(null); }}
        keyboardType={bluetooth ? 'decimal-pad' : 'number-pad'} editable={nearby.state === 'connected'}
        hint={preview?.deltaPpm != null ? `About +${preview.deltaPpm.toFixed(1)} ppm chlorine once mixed (${fmtFlOz(ml!)}).` : undefined} />
      {preview && preview.reasons.filter(r => r !== 'not_connected').map(r => (
        <Text key={r} style={styles.warn}>{refusalText(r)}</Text>
      ))}
      <Button title={`Dose ${chem}`} onPress={send} busy={busy} disabled={!preview?.allowed}
        accessibilityHint="The controller checks every safety rule again before it doses" />
      {answer && <Text style={styles.body} accessibilityLiveRegion="polite">{answer}</Text>}
      <Text style={styles.muted}>
        {bluetooth
          ? `The controller re-checks its settings, pause, pump lockouts, the ${BLE_DOSE.mixWaitMs / 1000} s mixing wait, the ` +
            `${BLE_DOSE.maxFcPpm} ppm chlorine limit and the bottom of your pH range before it doses. ${BLE_DOSE.minMl} to ` +
            `${BLE_DOSE.maxMl} mL at a time.`
          : `The controller re-checks flow, the 30 minute gap between chemicals, the ${SPEC.fcOverdoseLimitPpm} ppm limit and ` +
            'the daily limit before it doses.'}
      </Text>
    </Card>
  );
}

/** Bluetooth firmware only: run a pump briefly to fill an empty tube. The firmware does no safety check on PRIME. */
function PrimePump() {
  const nearby = useNearbyController();
  const [chem, setChem] = useState<Chem>('chlorine');
  const [secText, setSecText] = useState('5');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);
  const sec = parseNumber(secText);
  const valid = sec != null && sec >= 1 && sec <= 30;
  const device = nearby.device as BleLocalDevice | null;

  const run = () => confirmAction(`Run the ${chem} pump for ${sec} s?`,
    'This pumps chemical into the pool without the controller\'s dosing checks. Use it only to fill an empty tube.',
    'Run pump', async () => {
      if (!device || sec == null) return;
      setBusy(true); setAnswer(null);
      try {
        const r = await device.prime(chem, sec);
        setAnswer(r.accepted ? (r.message ?? 'The pump is running.') : `The controller refused: ${r.reasons.map(refusalText).join(' ')}`);
      } catch {
        setAnswer('The controller did not answer, so the pump did not run.');
      } finally { setBusy(false); }
    });

  return (
    <Card title="Prime a pump">
      <NearbyOnlyNotice state={nearby.state} what="Priming" onConnect={nearby.connect} />
      <Text style={styles.muted}>
        Priming runs a pump for a few seconds to fill its tube after a refill. It skips the controller&rsquo;s dosing checks, so use
        Manual dose to add chemical to the pool. It appears in the dose log.
      </Text>
      <Segmented value={chem} options={[{ value: 'chlorine', label: 'Chlorine' }, { value: 'acid', label: 'Acid' }]}
        onChange={c => { setChem(c); setAnswer(null); }} />
      <Field label="Seconds (1 to 30)" value={secText} onChangeText={t => { setSecText(t); setAnswer(null); }} keyboardType="number-pad"
        editable={nearby.state === 'connected'} error={secText && !valid ? 'Enter 1 to 30 seconds.' : null} />
      <Button title={`Prime ${chem} pump`} onPress={run} busy={busy} disabled={!valid || nearby.state !== 'connected'} />
      {answer && <Text style={styles.body} accessibilityLiveRegion="polite">{answer}</Text>}
    </Card>
  );
}

function Diagnostics() {
  const { mockLocal } = useData();
  const [away, setAway] = useState(mockLocal ? !mockLocal.reachable : false);
  if (!INSTRUMENT && !mockLocal) return null;
  return (
    <Card title="Diagnostics">
      {INSTRUMENT && (
        <Button title="Export timing log" kind="secondary"
          onPress={() => Share.share({ title: 'EZ Pool timing log', message: exportTimingLog() })} />
      )}
      {mockLocal && (
        <Row label="Demo: simulate out of Bluetooth range">
          <Switch value={away} accessibilityLabel="Simulate out of Bluetooth range"
            onValueChange={v => { mockLocal.setReachable(!v); setAway(v); }} />
        </Row>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg, gap: space.md, paddingBottom: space.xl * 2 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  row: { flexDirection: 'row', gap: space.md },
  muted: { fontSize: font.small, color: colors.textMuted, lineHeight: 18 },
  body: { fontSize: font.body, color: colors.text, lineHeight: 21 },
  warn: { fontSize: font.small, color: colors.warn },
  error: { fontSize: font.body, color: colors.bad },
  link: { color: colors.primary, fontWeight: '600', fontSize: font.body, paddingTop: space.sm },
  value: { fontSize: font.body, fontWeight: '600', color: colors.text },
});

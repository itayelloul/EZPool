import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Share, StyleSheet, Switch, Text, View } from 'react-native';
import { Card } from '../components/Card';
import { DeviceLocationForm } from '../components/DeviceLocationForm';
import { Button, Field, HomeOnlyNotice, Row, Segmented } from '../components/Form';
import { Pill } from '../components/Pill';
import { useData } from '../data/DataProvider';
import type { Chem, DeviceSettings, Surface } from '../data/types';
import { useActions, useDevice } from '../hooks/data';
import { useHomeNetwork } from '../hooks/useHomeNetwork';
import { INSTRUMENT, exportTimingLog } from '../instrumentation/timing';
import { ago, settingsDelivery } from '../lib/display';
import { fmtFlOz } from '../lib/format';
import { SPEC } from '../lib/formulas';
import { parseNumber, validateSettings } from '../lib/validation';
import { refusalText } from '../net/local';
import { colors, font, space } from '../theme';

const SURFACES: { value: Surface; label: string }[] = [
  { value: 'plaster', label: 'Plaster' }, { value: 'vinyl', label: 'Vinyl' }, { value: 'fiberglass', label: 'Fiberglass' },
  { value: 'pebble', label: 'Pebble' }, { value: 'other', label: 'Other' },
];
type NumKey = 'poolGal' | 'fcTargetPpm' | 'phTargetLow' | 'phTargetHigh' | 'dailyChlorineLimitMl' | 'pumpGpm' | 'capacityGal';
const NUM_KEYS: NumKey[] = ['poolGal', 'fcTargetPpm', 'phTargetLow', 'phTargetHigh', 'dailyChlorineLimitMl', 'pumpGpm', 'capacityGal'];
const OPTIONAL: NumKey[] = ['pumpGpm'];

const signal = (rssi: number) => (rssi >= -60 ? 'Strong' : rssi >= -72 ? 'Good' : rssi >= -82 ? 'Weak' : 'Very weak');

export default function SetupScreen() {
  const device = useDevice();
  const { updateSettings } = useActions();
  const settings = device.data?.settings;
  const [form, setForm] = useState<Record<NumKey, string> | null>(null);
  const [surface, setSurface] = useState<Surface>('plaster');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!settings || form) return;
    setForm(Object.fromEntries(NUM_KEYS.map(k => [k, settings[k] != null ? String(settings[k]) : ''])) as Record<NumKey, string>);
    setSurface(settings.surface);
  }, [settings, form]);

  if (!device.data || !settings || !form) {
    return <View style={styles.center}><Text style={styles.muted}>{device.loading ? 'Loading…' : 'No device linked.'}</Text></View>;
  }

  const patch: Partial<DeviceSettings> = { surface };
  const parseErrors: Partial<Record<NumKey, string>> = {};
  for (const k of NUM_KEYS) {
    if (!form[k].trim() && OPTIONAL.includes(k)) continue;
    const v = parseNumber(form[k]);
    if (v == null) parseErrors[k] = 'Enter a number.'; else patch[k] = v;
  }
  const check = validateSettings(patch);
  const errors = { ...check.errors, ...parseErrors };
  const dirty = surface !== settings.surface || NUM_KEYS.some(k => patch[k] !== settings[k] && !(patch[k] == null && settings[k] == null));
  const set = (k: NumKey) => (t: string) => { setForm({ ...form, [k]: t }); setSaved(false); };

  async function save() {
    await updateSettings({ ...patch, pumpGpm: patch.pumpGpm });
    setSaved(true);
  }

  const { status } = device.data;
  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Card title="Dosing">
          <Row label="Pause dosing">
            <Switch value={settings.pausedDosing} onValueChange={v => updateSettings({ pausedDosing: v })} accessibilityLabel="Pause dosing" />
          </Row>
          <Text style={styles.muted}>Works from anywhere. The device keeps reading the water while paused.</Text>
        </Card>

        <Card title="Pool">
          <Field label="Pool volume (gallons)" value={form.poolGal} onChangeText={set('poolGal')} keyboardType="number-pad"
            error={errors.poolGal} warning={check.warnings.poolGal} />
          <Segmented label="Surface" value={surface} options={SURFACES} onChange={v => { setSurface(v); setSaved(false); }} />
          <Field label="Pool pump flow (gpm, optional)" value={form.pumpGpm} onChangeText={set('pumpGpm')} keyboardType="decimal-pad"
            error={errors.pumpGpm}
            hint="Helps the device judge how fast chemicals mix in. If empty, the device estimates it from the pool volume." />
          <Field label="Chlorine tank size (gallons)" value={form.capacityGal} onChangeText={set('capacityGal')} keyboardType="decimal-pad"
            error={errors.capacityGal} />
        </Card>

        <Card title="Targets">
          <Field label="Chlorine target (ppm)" value={form.fcTargetPpm} onChangeText={set('fcTargetPpm')} keyboardType="decimal-pad"
            error={errors.fcTargetPpm} hint="1 to 3 ppm. The default is 2.0." />
          <View style={styles.row}>
            <View style={styles.flex}><Field label="pH low" value={form.phTargetLow} onChangeText={set('phTargetLow')} keyboardType="decimal-pad" error={errors.phTargetLow} /></View>
            <View style={styles.flex}><Field label="pH high" value={form.phTargetHigh} onChangeText={set('phTargetHigh')} keyboardType="decimal-pad" /></View>
          </View>
          <Field label="Daily chlorine limit (mL)" value={form.dailyChlorineLimitMl} onChangeText={set('dailyChlorineLimitMl')}
            keyboardType="number-pad" error={errors.dailyChlorineLimitMl}
            hint={patch.dailyChlorineLimitMl ? `${fmtFlOz(patch.dailyChlorineLimitMl)} a day at most.` : undefined} />
          <Button title={saved && !dirty ? 'Saved' : 'Save settings'} onPress={save} disabled={!dirty || Object.keys(errors).length > 0} />
          <SettingsDelivery pendingWrites={device.hasPendingWrites} rev={settings.rev} applied={status.settingsRevApplied} />
        </Card>

        <ManualDose settings={settings} flowOk={status.flowOk} />

        <Card title="Sensors and controller">
          <Row label="Chlorine sensor"><Pill text={status.fcSensorOk ? 'OK' : 'Fault'} tone={status.fcSensorOk ? 'ok' : 'bad'} /></Row>
          <Row label="pH probe"><Pill text={status.phSensorOk ? 'OK' : 'Fault'} tone={status.phSensorOk ? 'ok' : 'bad'} /></Row>
          <Row label="Dosing state"><Text style={styles.value}>{status.dosingState}</Text></Row>
          <Row label="Last heard from"><Text style={styles.value}>{ago(Date.now(), status.lastSeen)}</Text></Row>
          <Row label="Wi-Fi signal"><Text style={styles.value}>{signal(status.rssi)} ({status.rssi} dBm)</Text></Row>
          <Row label="Firmware"><Text style={styles.value}>{device.data.fwVersion}</Text></Row>
          <Row label="Controller IP"><Text style={styles.value}>{status.lanIp}</Text></Row>
        </Card>

        <WeatherLocation />
        <Diagnostics />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function SettingsDelivery(a: { pendingWrites: boolean; rev?: number; applied?: number }) {
  const state = settingsDelivery(a);
  return (
    <View style={styles.delivery} accessibilityLiveRegion="polite">
      <Pill tone={state === 'applied' ? 'ok' : 'neutral'}
        text={state === 'applied' ? 'Applied on the device' : state === 'syncing' ? 'Waiting to sync' : 'Sent, waiting for the device'} />
      <Text style={styles.muted}>
        {state === 'applied' ? 'The device doses from these settings.'
          : state === 'syncing' ? 'The device gets the change when you are back online.'
          : 'The device picks up changes at its next check. It keeps dosing from its previous settings until then.'}
      </Text>
    </View>
  );
}

/** Manual dose request. The controller runs every safety check and decides; the app only shows its answer. */
function ManualDose({ settings, flowOk }: { settings: DeviceSettings; flowOk: boolean }) {
  const home = useHomeNetwork();
  const [chem, setChem] = useState<Chem>('chlorine');
  const [mlText, setMlText] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);
  const ml = parseNumber(mlText);
  const valid = ml != null && Number.isInteger(ml) && ml > 0;
  // Known device state, shown as a heads-up only. The device still has the final say.
  const notes = [!flowOk && 'no_flow', settings.pausedDosing && 'paused'].filter((r): r is string => !!r);

  async function send() {
    if (!home.device || ml == null) return;
    setBusy(true); setAnswer(null);
    try {
      const r = await home.device.dose({ chem, ml });
      setAnswer(r.accepted ? (r.message ?? 'The device accepted the dose.') : `The device refused: ${r.reasons.map(refusalText).join(' ')}`);
      if (r.accepted) setMlText('');
    } catch {
      setAnswer('The controller did not answer, so nothing was dosed.');
    } finally { setBusy(false); }
  }

  return (
    <Card title="Manual dose">
      <HomeOnlyNotice state={home.state} what="Manual doses" onRetry={home.recheck} />
      <Segmented value={chem} options={[{ value: 'chlorine', label: 'Chlorine' }, { value: 'acid', label: 'Acid' }]}
        onChange={c => { setChem(c); setAnswer(null); }} />
      <Field label="Amount (mL)" value={mlText} onChangeText={t => { setMlText(t); setAnswer(null); }} keyboardType="number-pad"
        editable={home.state === 'home'} error={mlText && !valid ? 'Enter a whole number of mL.' : null}
        hint={valid ? `${fmtFlOz(ml)}.` : undefined} />
      {home.state === 'home' && notes.map(r => <Text key={r} style={styles.warn}>{refusalText(r)}</Text>)}
      <Button title={`Dose ${chem}`} onPress={send} busy={busy} disabled={home.state !== 'home' || !valid}
        accessibilityHint="The controller checks every safety rule again before it doses" />
      {answer && <Text style={styles.body} accessibilityLiveRegion="polite">{answer}</Text>}
      <Text style={styles.muted}>
        The controller checks flow, the 30 minute gap between chemicals, the {SPEC.fcOverdoseLimitPpm} ppm limit and the daily
        limit before it doses, and tells you if it refuses.
      </Text>
    </Card>
  );
}

function WeatherLocation() {
  const home = useHomeNetwork();
  return (
    <Card title="Weather location">
      <HomeOnlyNotice state={home.state} what="Sending a location to the controller" onRetry={home.recheck} />
      <DeviceLocationForm device={home.device} />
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
        <Row label="Demo: simulate away from home">
          <Switch value={away} accessibilityLabel="Simulate away from home"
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
  delivery: { gap: space.xs },
  value: { fontSize: font.body, fontWeight: '600', color: colors.text },
});

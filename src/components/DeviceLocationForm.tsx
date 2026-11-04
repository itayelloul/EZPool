/**
 * Weather location for the controller's own forecast lookups (Section 5.8, constraint 3). The coordinates go only to
 * the controller over the home network and are never saved in the app, Firestore or analytics. Entries are cleared
 * once sent. src/constraints.test.ts checks this file imports nothing that could persist or sync data.
 */
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { LocalDevice } from '../net/local';
import { refusalText } from '../net/local';
import { parseNumber } from '../lib/validation';
import { colors, font, space } from '../theme';
import { Button, Field } from './Form';

export function DeviceLocationForm({ device }: { device: LocalDevice | null }) {
  const [latText, setLatText] = useState('');
  const [lonText, setLonText] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const la = parseNumber(latText), lo = parseNumber(lonText);
  const valid = la != null && lo != null && Math.abs(la) <= 90 && Math.abs(lo) <= 180;

  async function send() {
    if (!device || !valid) return;
    setBusy(true);
    try {
      const r = await device.setLocation(la!, lo!);
      setMsg(r.accepted ? 'Sent to the controller. It is not stored on this phone or online.' : r.reasons.map(refusalText).join(' '));
      if (r.accepted) { setLatText(''); setLonText(''); }
    } catch {
      setMsg('The controller did not answer.');
    } finally { setBusy(false); }
  }

  return (
    <View style={styles.wrap}>
      <Text style={styles.muted}>
        The controller looks up the weather itself so it can prepare for rain, heat and strong sun. Your pool location is
        sent only to the controller and never leaves your home network.
      </Text>
      <View style={styles.row}>
        <View style={styles.flex}><Field label="Latitude" value={latText} onChangeText={setLatText} keyboardType="numbers-and-punctuation" editable={!!device} /></View>
        <View style={styles.flex}><Field label="Longitude" value={lonText} onChangeText={setLonText} keyboardType="numbers-and-punctuation" editable={!!device} /></View>
      </View>
      <Button title="Send to controller" kind="secondary" onPress={send} disabled={!device || !valid} busy={busy} />
      {msg && <Text style={styles.muted}>{msg}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.sm },
  row: { flexDirection: 'row', gap: space.md },
  flex: { flex: 1 },
  muted: { fontSize: font.small, color: colors.textMuted, lineHeight: 18 },
});

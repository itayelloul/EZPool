/**
 * Shared notices for load errors and offline state (Build Plan Sections 4.6 and 7, constraint 7).
 * Data already on screen stays there; the notice says why it may be stale and that dosing continues on the device.
 */
import { StyleSheet, Text } from 'react-native';
import { useDevice } from '../hooks/data';
import { useConnection } from '../hooks/useConnection';
import { useNow } from '../hooks/useNow';
import { colors, font } from '../theme';
import { Card } from './Card';

const CONTINUES = 'Dosing continues on the device.';

export function LoadError({ error, what, hasData }: { error: Error | null; what: string; hasData: boolean }) {
  if (!error) return null;
  const denied = /permission|denied|unauthor/i.test(error.message);
  const text = hasData
    ? `Couldn't update ${what}. Showing the last data we have. ${CONTINUES}`
    : denied
      ? `This account can't see ${what}. Check you're signed in to the account that owns this pool. ${CONTINUES}`
      : `Couldn't load ${what}. Check your connection. ${CONTINUES}`;
  return <Card><Text style={styles.warn} accessibilityRole="alert">{text}</Text></Card>;
}

/** Offline / not-yet-live banner for screens other than Home, which shows its own. */
export function ConnectionBanner() {
  const now = useNow(30_000);
  const device = useDevice();
  const conn = useConnection(device, now);
  if (!conn || conn.live || !conn.banner) return null;
  return <Card><Text style={styles.warn} accessibilityRole="alert">{conn.banner}</Text></Card>;
}

const styles = StyleSheet.create({
  warn: { fontSize: font.body, color: colors.warn, fontWeight: '600', lineHeight: 21 },
});

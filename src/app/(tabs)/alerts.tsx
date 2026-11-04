import { useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { AlertCard } from '../../components/AlertCard';
import { NotificationSettings } from '../../components/NotificationSettings';
import { Pill } from '../../components/Pill';
import { ConnectionBanner, LoadError } from '../../components/StatusNotices';
import { useActions, useAlerts, useUser } from '../../hooks/data';
import { useScreenTiming } from '../../instrumentation/timing';
import { colors, font, radius, space } from '../../theme';

const SEVERITY_RANK = { safety: 0, warning: 1, info: 2 } as const;

export default function AlertsScreen() {
  const [tab, setTab] = useState<'active' | 'history'>('active');
  const alerts = useAlerts();
  const user = useUser();
  const { markAlertSeen, updateUser } = useActions();
  // Alerts unseen when the owner opened this screen keep their "New" tag until they leave.
  const newIds = useRef(new Set<string>());
  const active = (alerts.data ?? []).filter(a => a.resolvedTs == null);
  useScreenTiming('alerts', { hasData: !!alerts.data, fromCache: alerts.fromCache });

  useEffect(() => {
    for (const a of active) {
      if (!a.seen && !newIds.current.has(a.id)) { newIds.current.add(a.id); markAlertSeen(a.id); }
    }
  }, [active, markAlertSeen]);

  const list = (tab === 'active' ? active : (alerts.data ?? []).filter(a => a.resolvedTs != null))
    .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.ts - a.ts);

  return (
    <View style={styles.screen}>
      <View style={styles.tabs} accessibilityRole="tablist">
        {(['active', 'history'] as const).map(t => (
          <Pressable key={t} onPress={() => setTab(t)} style={[styles.tab, tab === t && styles.tabOn]}
            accessibilityRole="tab" accessibilityState={{ selected: tab === t }}>
            <Text style={[styles.tabText, tab === t && styles.tabTextOn]}>{t === 'active' ? 'Active' : 'History'}</Text>
          </Pressable>
        ))}
      </View>
      <FlatList
        data={list}
        keyExtractor={a => a.id}
        renderItem={({ item }) => (
          <View>
            {newIds.current.has(item.id) && <View style={styles.newTag}><Pill text="New" tone="neutral" /></View>}
            <AlertCard alert={item} />
          </View>
        )}
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          <>
            <ConnectionBanner />
            <LoadError error={alerts.error} what="alerts" hasData={!!alerts.data?.length} />
          </>
        }
        ListEmptyComponent={
          <Text style={styles.empty}>
            {alerts.loading ? 'Loading…' : tab === 'active' ? 'No active alerts. Everything looks normal.' : 'No past alerts.'}
          </Text>
        }
        ListFooterComponent={user.data ? <NotificationSettings user={user.data} onChange={updateUser} /> : undefined}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  tabs: {
    flexDirection: 'row', margin: space.lg, marginBottom: space.sm, borderRadius: radius.sm,
    borderWidth: 1, borderColor: colors.primary, overflow: 'hidden',
  },
  tab: { flex: 1, alignItems: 'center', paddingVertical: space.sm, backgroundColor: colors.card },
  tabOn: { backgroundColor: colors.primary },
  tabText: { fontSize: font.body, fontWeight: '600', color: colors.primary },
  tabTextOn: { color: colors.primaryText },
  list: { padding: space.lg, gap: space.md },
  newTag: { position: 'absolute', top: -8, right: space.md, zIndex: 1 },
  empty: { textAlign: 'center', color: colors.textMuted, marginVertical: space.xl },
});

import { useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { DoseRow } from '../../components/DoseRow';
import { ConnectionBanner, LoadError } from '../../components/StatusNotices';
import type { DoseFilter } from '../../data/source';
import { useDevice, useDoses } from '../../hooks/data';
import { useScreenTiming } from '../../instrumentation/timing';
import { colors, font, radius, space } from '../../theme';

const FILTERS: { key: DoseFilter; label: string }[] = [
  { key: 'all', label: 'All' }, { key: 'chlorine', label: 'Chlorine' },
  { key: 'acid', label: 'Acid' }, { key: 'skipped', label: 'Skipped' },
];
const PAGE = 30;

export default function DoseLogScreen() {
  const [filter, setFilter] = useState<DoseFilter>('all');
  const [limit, setLimit] = useState(PAGE);
  const device = useDevice();
  const doses = useDoses(filter, limit);
  const target = device.data?.settings.fcTargetPpm ?? 2;
  useScreenTiming('dose-log', { hasData: !!doses.data, fromCache: doses.fromCache });

  return (
    <View style={styles.screen}>
      <View style={styles.filters} accessibilityRole="tablist">
        {FILTERS.map(f => (
          <Pressable key={f.key} onPress={() => { setFilter(f.key); setLimit(PAGE); }}
            style={[styles.chip, filter === f.key && styles.chipOn]}
            accessibilityRole="tab" accessibilityState={{ selected: filter === f.key }}>
            <Text style={[styles.chipText, filter === f.key && styles.chipTextOn]}>{f.label}</Text>
          </Pressable>
        ))}
      </View>
      <FlatList
        data={doses.data ?? []}
        keyExtractor={d => d.id}
        renderItem={({ item }) => <DoseRow dose={item} fcTargetPpm={target} />}
        ItemSeparatorComponent={() => <View style={styles.sep} />}
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          <View style={styles.header}>
            <ConnectionBanner />
            <LoadError error={doses.error} what="the dose log" hasData={!!doses.data?.length} />
          </View>
        }
        onEndReached={() => { if ((doses.data?.length ?? 0) >= limit) setLimit(l => l + PAGE); }}
        onEndReachedThreshold={0.5}
        ListEmptyComponent={
          <Text style={styles.empty}>
            {doses.loading ? 'Loading…' : doses.error ? '' : filter === 'skipped' ? 'No skipped doses. Every check that needed chemical got it.'
              : 'No doses yet. Every dose and every skipped dose will be listed here with the reason.'}
          </Text>
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  filters: { flexDirection: 'row', gap: space.sm, padding: space.lg, paddingBottom: space.sm },
  chip: {
    paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.pill,
    borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card,
  },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontSize: font.small, color: colors.text, fontWeight: '600' },
  chipTextOn: { color: colors.primaryText },
  list: { paddingHorizontal: space.lg, paddingBottom: space.xl },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  empty: { textAlign: 'center', color: colors.textMuted, marginTop: space.xl, lineHeight: 20 },
  header: { gap: space.md, paddingBottom: space.sm },
});

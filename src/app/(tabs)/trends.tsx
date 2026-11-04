import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Card } from '../../components/Card';
import { Pill } from '../../components/Pill';
import { ConnectionBanner, LoadError } from '../../components/StatusNotices';
import { ChartLegend, TrendChart } from '../../components/TrendChart';
import { useDevice, useDoses, useReadings, useRollups, useTests, useUser } from '../../hooks/data';
import { useNow } from '../../hooks/useNow';
import { fcBand } from '../../lib/display';
import { fmtFlOz } from '../../lib/format';
import { DAY, TREND_RANGES, mlToGal } from '../../lib/formulas';
import { monthlyTotals } from '../../lib/rollups';
import {
  RANGE_LABEL, latest, markers, seriesFromReadings, seriesFromRollups, usesRollups, windowTimeInRange,
  type ChartPoint, type Metric, type RangeKey,
} from '../../lib/trends';
import { useScreenTiming } from '../../instrumentation/timing';
import { colors, font, radius, space } from '../../theme';

const RANGES = Object.keys(TREND_RANGES) as RangeKey[];
const TIR_TARGET = 0.9; // Table D-6 (proposed)

const METRICS: { metric: Metric; label: string; unit: string; digits: number; minSpan: number }[] = [
  { metric: 'fc', label: 'Free chlorine', unit: 'ppm', digits: 1, minSpan: 1 },
  { metric: 'ph', label: 'pH', unit: '', digits: 1, minSpan: 0.4 },
  { metric: 'tempF', label: 'Water temperature', unit: '°F', digits: 0, minSpan: 6 },
];

function summary(label: string, unit: string, digits: number, pts: ChartPoint[], range: RangeKey, band: [number, number] | null) {
  const vs = pts.map(p => p.v).filter((v): v is number => v != null);
  if (!vs.length) return `${label}: no readings in the last ${RANGE_LABEL[range]}.`;
  const f = (v: number) => `${v.toFixed(digits)}${unit ? ` ${unit}` : ''}`;
  return `${label} over the last ${RANGE_LABEL[range]}: latest ${f(latest(pts)!)}, low ${f(Math.min(...vs))}, high ${f(Math.max(...vs))}`
    + (band ? `, target ${f(band[0])} to ${f(band[1])}.` : '.');
}

export default function TrendsScreen() {
  const [range, setRange] = useState<RangeKey>('24h');
  const span = TREND_RANGES[range].spanMs;
  const now = useNow(60_000); // the window slides as new readings arrive
  const fromMs = now - span;
  const device = useDevice();
  const user = useUser();
  const readings = useReadings(usesRollups(range) ? DAY : span);
  const rollups = useRollups(365 * DAY);
  const doses = useDoses('all', 400);
  const tests = useTests(span);

  const settings = device.data?.settings;
  const tz = user.data?.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const target = settings?.fcTargetPpm ?? 2;
  const windowRollups = (rollups.data ?? []).filter(r => {
    const t = Number(new Date(`${r.date.slice(0, 4)}-${r.date.slice(4, 6)}-${r.date.slice(6, 8)}T12:00:00`));
    return t >= fromMs;
  });
  const tir = windowTimeInRange(range, (readings.data ?? []).filter(r => r.sampleTs >= fromMs), windowRollups, target);
  const today = new Date();
  const thisMonth = monthlyTotals(rollups.data ?? [], today.getFullYear(), today.getMonth() + 1);
  const lastMonthDate = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  const lastMonth = monthlyTotals(rollups.data ?? [], lastMonthDate.getFullYear(), lastMonthDate.getMonth() + 1);
  const loading = readings.loading || rollups.loading || device.loading;
  useScreenTiming('trends', { hasData: !!readings.data, fromCache: readings.fromCache });

  const bandFor = (m: Metric): [number, number] | null =>
    !settings ? null : m === 'fc' ? fcBand(settings.fcTargetPpm) : m === 'ph' ? [settings.phTargetLow, settings.phTargetHigh] : null;

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <ConnectionBanner />
      <LoadError error={readings.error ?? rollups.error} what="your history" hasData={!!readings.data?.length} />
      <View style={styles.tabs} accessibilityRole="tablist">
        {RANGES.map(r => (
          <Pressable key={r} onPress={() => setRange(r)} style={[styles.tab, range === r && styles.tabOn]}
            accessibilityRole="tab" accessibilityState={{ selected: range === r }} accessibilityLabel={RANGE_LABEL[r]}>
            <Text style={[styles.tabText, range === r && styles.tabTextOn]}>{r}</Text>
          </Pressable>
        ))}
      </View>

      {Number.isFinite(tir) && (
        <View style={styles.tir}>
          <Pill text={`In range ${Math.round(tir * 100)}% of the time`} tone={tir >= TIR_TARGET ? 'ok' : 'warn'} />
          <Text style={styles.muted}>Chlorine within 0.5 ppm of target and pH 7.2 to 7.8</Text>
        </View>
      )}

      {METRICS.map(({ metric, label, unit, digits, minSpan }) => {
        const pts = usesRollups(range)
          ? seriesFromRollups(windowRollups, metric, tz)
          : seriesFromReadings((readings.data ?? []).filter(r => r.sampleTs >= fromMs), metric, range);
        const band = bandFor(metric);
        const ms = usesRollups(range) ? [] : markers(doses.data ?? [], tests.data ?? [], metric, fromMs);
        const last = latest(pts);
        return (
          <Card key={metric} title={label}
            right={last != null ? <Text style={styles.muted}>latest {last.toFixed(digits)}{unit ? ` ${unit}` : ''}</Text> : undefined}>
            {pts.some(p => p.v != null) ? (
              <>
                <TrendChart points={pts} band={band} markers={ms} fromMs={fromMs} toMs={now} range={range}
                  digits={digits} minSpan={minSpan} a11ySummary={summary(label, unit, digits, pts, range, band)} />
                <ChartLegend items={[
                  ...(band ? ['band' as const] : []),
                  ...(ms.some(m => m.kind === 'chlorine') ? ['chlorine' as const] : []),
                  ...(ms.some(m => m.kind === 'acid') ? ['acid' as const] : []),
                  ...(ms.some(m => m.kind === 'test') ? ['test' as const] : []),
                ]} />
                {usesRollups(range) && <Text style={styles.muted}>Daily averages. Gaps are days with no readings.</Text>}
              </>
            ) : (
              <Text style={styles.muted}>{loading ? 'Loading…' : `No readings in the last ${RANGE_LABEL[range]}.`}</Text>
            )}
          </Card>
        );
      })}

      <Card title="Chemical use">
        <Totals label="This month" t={thisMonth} />
        <Totals label="Last month" t={lastMonth} />
      </Card>
    </ScrollView>
  );
}

function Totals({ label, t }: { label: string; t: ReturnType<typeof monthlyTotals> }) {
  return (
    <View style={styles.totals} accessible
      accessibilityLabel={`${label}: chlorine ${mlToGal(t.clMl).toFixed(1)} gallons, acid ${fmtFlOz(t.acidMl)}, ${t.nDoses} doses`}>
      <Text style={styles.totalsLabel}>{label}</Text>
      <Text style={styles.body}>
        Chlorine {mlToGal(t.clMl).toFixed(1)} gal ({fmtFlOz(t.clMl)}) · Acid {fmtFlOz(t.acidMl)} · {t.nDoses} doses
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg, gap: space.md },
  tabs: { flexDirection: 'row', borderRadius: radius.sm, borderWidth: 1, borderColor: colors.primary, overflow: 'hidden' },
  tab: { flex: 1, alignItems: 'center', paddingVertical: space.sm, backgroundColor: colors.card },
  tabOn: { backgroundColor: colors.primary },
  tabText: { fontSize: font.body, fontWeight: '600', color: colors.primary },
  tabTextOn: { color: colors.primaryText },
  tir: { gap: 4 },
  muted: { fontSize: font.small, color: colors.textMuted },
  body: { fontSize: font.body, color: colors.text, lineHeight: 21 },
  totals: { gap: 2, paddingVertical: 4 },
  totalsLabel: { fontSize: font.small, fontWeight: '600', color: colors.textMuted },
});

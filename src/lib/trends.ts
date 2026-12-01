/**
 * Chart series for the Trends screen (Build Plan Section 5.2). 24 h uses raw readings; 7 d and 30 d downsample raw
 * readings; 1 y plots daily rollups. Gaps (pump off, outages) break the line rather than being interpolated.
 */
import { HOUR, TREND_RANGES, downsample, timeInRange } from './formulas';
import { rollupNoonMs, rollupTimeInRange, withChemistry } from './rollups';
import type { DailyRollup, Dose, OwnerTest, Reading } from '../data/types';

export type RangeKey = keyof typeof TREND_RANGES;
export type Metric = 'fc' | 'ph' | 'tempF';
/** v null marks a break in the line. */
export interface ChartPoint { tMs: number; v: number | null }
export interface ChartMarker { tMs: number; kind: 'chlorine' | 'acid' | 'test'; v?: number }

/** Never draw a line across more than 2 hours without data (Section 5.2). */
export const MAX_GAP_MS = 2 * HOUR;

export const RANGE_LABEL: Record<RangeKey, string> = { '24h': '24 hours', '7d': '7 days', '30d': '30 days', '1y': '1 year' };
export const usesRollups = (range: RangeKey) => range === '1y';

function withGaps(points: { tMs: number; v: number }[], maxGapMs: number): ChartPoint[] {
  const out: ChartPoint[] = [];
  points.forEach((p, i) => {
    if (i > 0 && p.tMs - points[i - 1].tMs > maxGapMs) out.push({ tMs: (p.tMs + points[i - 1].tMs) / 2, v: null });
    out.push(p);
  });
  return out;
}

export function seriesFromReadings(readings: Reading[], metric: Metric, range: RangeKey): ChartPoint[] {
  const raw = readings.flatMap(r => { const v = r[metric]; return v == null ? [] : [{ tMs: r.sampleTs, v }]; });
  const { bucketMs } = TREND_RANGES[range];
  const pts = range === '24h' ? raw : downsample(raw, bucketMs).map(b => ({ tMs: b.tMs + bucketMs / 2, v: b.avg }));
  return withGaps(pts, Math.max(MAX_GAP_MS, bucketMs * 1.5));
}

const ROLLUP_FIELD: Record<Metric, keyof Pick<DailyRollup, 'fcAvg' | 'phAvg' | 'tempAvg'>> = {
  fc: 'fcAvg', ph: 'phAvg', tempF: 'tempAvg',
};

export function seriesFromRollups(rollups: DailyRollup[], metric: Metric, tz: string): ChartPoint[] {
  const pts = rollups.filter(r => r.nReadings > 0).map(r => ({ tMs: rollupNoonMs(r.date, tz), v: r[ROLLUP_FIELD[metric]] }));
  return withGaps(pts, 2 * TREND_RANGES['1y'].bucketMs);
}

/** Dose markers (done doses only) and owner-test markers for the chart's metric. */
export function markers(doses: Dose[], tests: OwnerTest[], metric: Metric, fromMs: number): ChartMarker[] {
  const testKind = metric === 'tempF' ? 'temp' : metric;
  const chem = metric === 'fc' ? 'chlorine' : metric === 'ph' ? 'acid' : null; // doses only on the chart they move
  return [
    ...doses.filter(d => d.status === 'done' && d.ts >= fromMs && d.chem === chem)
      .map(d => ({ tMs: d.ts, kind: d.chem })),
    ...tests.filter(t => t.kind === testKind && t.ts >= fromMs).map(t => ({ tMs: t.ts, kind: 'test' as const, v: t.value })),
  ].sort((a, b) => a.tMs - b.tMs);
}

/** Share of samples in range for the window: raw readings for short views, rollups for 30 d and 1 y. */
export function windowTimeInRange(range: RangeKey, readings: Reading[], rollups: DailyRollup[], fcTarget: number): number {
  return range === '30d' || range === '1y' ? rollupTimeInRange(rollups) : timeInRange(withChemistry(readings), fcTarget);
}

/** y-axis domain that always shows the target band, padded so the line never touches the edges. */
export function yDomain(points: ChartPoint[], band: [number, number] | null, minSpan: number): [number, number] {
  const vs = points.map(p => p.v).filter((v): v is number => v != null && Number.isFinite(v));
  if (band) vs.push(...band);
  if (!vs.length) return [0, minSpan];
  let lo = Math.min(...vs), hi = Math.max(...vs);
  if (hi - lo < minSpan) { const mid = (lo + hi) / 2; lo = mid - minSpan / 2; hi = mid + minSpan / 2; }
  const pad = (hi - lo) * 0.08;
  return [lo - pad, hi + pad];
}

export function latest(points: ChartPoint[]): number | null {
  for (let i = points.length - 1; i >= 0; i--) if (points[i].v != null) return points[i].v;
  return null;
}

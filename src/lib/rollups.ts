/**
 * Daily rollups (Build Plan Section 4.1): one document per owner-local day so the 1 y chart and monthly totals read
 * 365 documents instead of 35,000 readings. Shared by the app (mock data) and the dailyRollup Cloud Function.
 */
import { timeInRange } from './formulas';
import type { DailyRollup, Dose, Reading } from '../data/types';

/** Offset of an IANA zone from UTC at an instant, in ms (positive east of UTC). Unknown zones count as UTC. */
export function tzOffsetMs(tMs: number, tz: string): number {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    }).formatToParts(tMs);
  } catch {
    return 0;
  }
  const get = (t: string) => Number(parts.find(p => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(tMs / 1000) * 1000;
}

/** yyyymmdd of the local day containing tMs in the zone. */
export function dayKeyInTz(tMs: number, tz: string): string {
  const d = new Date(tMs + tzOffsetMs(tMs, tz));
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
}

/** [start, end) in UTC ms of the local day containing tMs. Handles 23 and 25 hour DST days. */
export function dayBoundsInTz(tMs: number, tz: string): [number, number] {
  const key = dayKeyInTz(tMs, tz);
  const y = Number(key.slice(0, 4)), m = Number(key.slice(4, 6)) - 1, d = Number(key.slice(6, 8));
  const localMidnight = (yy: number, mm: number, dd: number) => {
    const guess = Date.UTC(yy, mm, dd);
    // Two passes settle the offset across a DST change.
    let t = guess - tzOffsetMs(guess, tz);
    t = guess - tzOffsetMs(t, tz);
    return t;
  };
  return [localMidnight(y, m, d), localMidnight(y, m, d + 1)];
}

/** Local noon of a rollup day, for plotting one point per day. */
export function rollupNoonMs(dateKey: string, tz: string): number {
  const guess = Date.UTC(Number(dateKey.slice(0, 4)), Number(dateKey.slice(4, 6)) - 1, Number(dateKey.slice(6, 8)), 12);
  return guess - tzOffsetMs(guess, tz);
}

/** Values that are present (a missing sensor reports null). */
export const present = (xs: (number | null)[]): number[] => xs.filter((x): x is number => x != null);
/** Readings with both chemistry values, the only ones that can count toward time in range. */
export const withChemistry = (rs: Reading[]) => rs.filter((r): r is Reading & { fc: number; ph: number } => r.fc != null && r.ph != null);

export function rollupForDay(date: string, readings: Reading[], doses: Dose[], fcTargetPpm: number): DailyRollup {
  const judged = withChemistry(readings);
  const fc = present(readings.map(r => r.fc)), ph = present(readings.map(r => r.ph));
  const done = doses.filter(d => d.status === 'done');
  const avg = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN);
  return {
    date,
    fcAvg: avg(fc), fcMin: fc.length ? Math.min(...fc) : NaN, fcMax: fc.length ? Math.max(...fc) : NaN,
    phAvg: avg(ph), phMin: ph.length ? Math.min(...ph) : NaN, phMax: ph.length ? Math.max(...ph) : NaN,
    tempAvg: avg(present(readings.map(r => r.tempF))),
    nReadings: judged.length,
    nInRange: judged.length ? Math.round(timeInRange(judged, fcTargetPpm) * judged.length) : 0,
    clMl: done.filter(d => d.chem === 'chlorine').reduce((s, d) => s + d.ml, 0),
    acidMl: done.filter(d => d.chem === 'acid').reduce((s, d) => s + d.ml, 0),
    nDoses: done.length,
  };
}

/** Rollups for every local day that has readings or doses, ascending by date. */
export function computeRollups(readings: Reading[], doses: Dose[], fcTargetPpm: number, tz: string): DailyRollup[] {
  const byDay = new Map<string, { rs: Reading[]; ds: Dose[] }>();
  const bucket = (k: string) => byDay.get(k) ?? byDay.set(k, { rs: [], ds: [] }).get(k)!;
  for (const r of readings) bucket(dayKeyInTz(r.sampleTs, tz)).rs.push(r);
  for (const d of doses) bucket(dayKeyInTz(d.ts, tz)).ds.push(d);
  return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([date, { rs, ds }]) => rollupForDay(date, rs, ds, fcTargetPpm));
}

/** Sum of chemical use and dose count for a calendar month (Trends monthly totals). */
export function monthlyTotals(rollups: DailyRollup[], year: number, month1to12: number) {
  const prefix = `${year}${String(month1to12).padStart(2, '0')}`;
  const days = rollups.filter(r => r.date.startsWith(prefix));
  return {
    days: days.length,
    clMl: days.reduce((s, r) => s + r.clMl, 0),
    acidMl: days.reduce((s, r) => s + r.acidMl, 0),
    nDoses: days.reduce((s, r) => s + r.nDoses, 0),
  };
}

/** Time in range from rollups (30 d and 1 y views, Section 5.2). */
export function rollupTimeInRange(rollups: DailyRollup[]): number {
  const n = rollups.reduce((s, r) => s + r.nReadings, 0);
  return n ? rollups.reduce((s, r) => s + r.nInRange, 0) / n : NaN;
}

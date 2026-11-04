import { DAY, HOUR, MIN } from './formulas';
import { latest, markers, seriesFromReadings, seriesFromRollups, windowTimeInRange, yDomain } from './trends';
import type { DailyRollup, Dose, OwnerTest, Reading } from '../data/types';

const r = (t: number, fc: number): Reading => ({ id: String(t), sampleTs: t, fc, ph: 7.5, tempF: 82, flowOk: true });

test('24 h keeps raw points and breaks the line at gaps over 2 hours', () => {
  const rs = [r(0, 2), r(15 * MIN, 2.1), r(30 * MIN, 2.2), r(6 * HOUR, 1.9), r(6 * HOUR + 15 * MIN, 1.8)];
  const s = seriesFromReadings(rs, 'fc', '24h');
  expect(s.filter(p => p.v == null)).toHaveLength(1);
  expect(s.filter(p => p.v != null)).toHaveLength(5);
  expect(latest(s)).toBe(1.8);
});

test('7 d downsamples to hourly averages', () => {
  const rs = Array.from({ length: 7 * 96 }, (_, i) => r(i * 15 * MIN, 2));
  const s = seriesFromReadings(rs, 'fc', '7d');
  expect(s).toHaveLength(7 * 24);
  expect(s.every(p => p.v === 2)).toBe(true);
});

test('1 y plots one point per rollup day with gaps for missing days', () => {
  const roll = (date: string): DailyRollup => ({
    date, fcAvg: 2, fcMin: 1.5, fcMax: 2.5, phAvg: 7.5, phMin: 7.4, phMax: 7.6, tempAvg: 82,
    nReadings: 72, nInRange: 60, clMl: 600, acidMl: 0, nDoses: 2,
  });
  const s = seriesFromRollups([roll('20260701'), roll('20260702'), roll('20260710')], 'ph', 'UTC');
  expect(s.map(p => p.v)).toEqual([7.5, 7.5, null, 7.5]);
  expect(windowTimeInRange('1y', [], [roll('20260701')], 2)).toBeCloseTo(60 / 72);
});

test('markers: chlorine doses on FC, acid on pH, tests of the same kind', () => {
  const dose = (ts: number, chem: Dose['chem'], status: Dose['status'] = 'done'): Dose =>
    ({ id: String(ts), ts, chem, ml: 300, status, reason: 'below_target', manual: false });
  const test = (ts: number, kind: OwnerTest['kind']): OwnerTest =>
    ({ id: String(ts), ts, kind, value: 2.2, method: 'dpd', sensorValueAtTest: 2, delta: 0.2, calibrated: false });
  const ds = [dose(HOUR, 'chlorine'), dose(2 * HOUR, 'acid'), dose(3 * HOUR, 'chlorine', 'skipped'), dose(-DAY, 'chlorine')];
  const ts = [test(4 * HOUR, 'fc'), test(5 * HOUR, 'ph')];
  expect(markers(ds, ts, 'fc', 0).map(m => m.kind)).toEqual(['chlorine', 'test']);
  expect(markers(ds, ts, 'ph', 0).map(m => m.kind)).toEqual(['acid', 'test']);
  expect(markers(ds, ts, 'tempF', 0)).toEqual([]);
});

test('y domain always includes the target band and a minimum span', () => {
  const [lo, hi] = yDomain([{ tMs: 0, v: 2.0 }, { tMs: 1, v: 2.05 }], [1.5, 2.5], 1);
  expect(lo).toBeLessThan(1.5);
  expect(hi).toBeGreaterThan(2.5);
  const [lo2, hi2] = yDomain([{ tMs: 0, v: 82 }], null, 6);
  expect(hi2 - lo2).toBeGreaterThanOrEqual(6);
});

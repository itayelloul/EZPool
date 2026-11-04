import { HOUR } from './formulas';
import { computeRollups, dayBoundsInTz, dayKeyInTz, monthlyTotals, rollupNoonMs, rollupTimeInRange, tzOffsetMs } from './rollups';
import type { Dose, Reading } from '../data/types';

const NY = 'America/New_York';

test('time zone offsets and local day keys', () => {
  expect(tzOffsetMs(Date.UTC(2026, 6, 1, 12), NY)).toBe(-4 * HOUR); // EDT
  expect(tzOffsetMs(Date.UTC(2026, 0, 1, 12), NY)).toBe(-5 * HOUR); // EST
  expect(tzOffsetMs(0, 'Not/AZone')).toBe(0);
  expect(dayKeyInTz(Date.UTC(2026, 6, 1, 3), NY)).toBe('20260630'); // 23:00 the day before in New York
  expect(dayKeyInTz(Date.UTC(2026, 6, 1, 5), NY)).toBe('20260701');
});

test('day bounds are local midnights, including 23 h and 25 h DST days', () => {
  const [s, e] = dayBoundsInTz(Date.UTC(2026, 6, 1, 16), NY);
  expect(s).toBe(Date.UTC(2026, 6, 1, 4));
  expect(e - s).toBe(24 * HOUR);
  const [s2, e2] = dayBoundsInTz(Date.UTC(2026, 2, 8, 16), NY); // spring forward
  expect(e2 - s2).toBe(23 * HOUR);
  const [s3, e3] = dayBoundsInTz(Date.UTC(2026, 10, 1, 16), NY); // fall back
  expect(e3 - s3).toBe(25 * HOUR);
  expect(rollupNoonMs('20260701', NY)).toBe(Date.UTC(2026, 6, 1, 16));
});

test('rollups by local day, monthly totals and time in range', () => {
  const r = (t: number, fc: number): Reading => ({ id: String(t), sampleTs: t, fc, ph: 7.5, tempF: 82, flowOk: true });
  const d = (t: number, chem: Dose['chem'], ml: number): Dose =>
    ({ id: String(t), ts: t, chem, ml, status: 'done', reason: 'below_target', manual: false });
  const day1 = Date.UTC(2026, 6, 1, 16), day2 = Date.UTC(2026, 6, 2, 16);
  const rollups = computeRollups(
    [r(day1, 2.0), r(day1 + HOUR, 3.0), r(day2, 2.1)],
    [d(day1, 'chlorine', 300), d(day2, 'acid', 380), { ...d(day2 + 1, 'chlorine', 0), status: 'skipped' }],
    2, NY,
  );
  expect(rollups.map(x => [x.date, x.nReadings, x.nInRange, x.clMl, x.acidMl, x.nDoses])).toEqual([
    ['20260701', 2, 1, 300, 0, 1],
    ['20260702', 1, 1, 0, 380, 1],
  ]);
  expect(monthlyTotals(rollups, 2026, 7)).toEqual({ days: 2, clMl: 300, acidMl: 380, nDoses: 2 });
  expect(monthlyTotals(rollups, 2026, 8).nDoses).toBe(0);
  expect(rollupTimeInRange(rollups)).toBeCloseTo(2 / 3);
});

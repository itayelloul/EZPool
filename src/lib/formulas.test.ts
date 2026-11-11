import * as f from './formulas';
const near = (a: number, b: number, tol: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(tol);

test('delivery delay about 4.16 s', () => near(f.deliveryDelayS(), 4.16, 0.01));
test('worst-case reading age 940 s (Cl) and 970 s (pH)', () => {
  expect(f.worstCaseReadingAgeS(30)).toBe(940); expect(f.worstCaseReadingAgeS(60)).toBe(970);
});
test('time constant 24.7 h, sampling at most 2.5 h', () => {
  near(f.fcTimeConstantH(), 24.66, 0.02); near(f.maxSampleIntervalH(f.fcTimeConstantH()), 2.47, 0.01);
});
test('supply: 12.5 gal bin, 3.8 gal/week -> days left', () => {
  const t = { capacityGal: 12.5, reserveGal: 1, pumpedSinceRefillMl: f.galToL(5) * 1000, dailyUseMl: f.galToL(0.55) * 1000, lowSwitchTripped: false };
  near(f.daysOfSupplyLeft(t), (12.5 - 5 - 1) / 0.55, 0.01);
  expect(f.daysOfSupplyLeft({ ...t, lowSwitchTripped: true })).toBeLessThanOrEqual(3);
  expect(f.needsRefillAlert({ ...t, pumpedSinceRefillMl: f.galToL(11) * 1000 })).toBe(true);
});
test('algae and drift', () => {
  expect(f.algaeWarning(3.0, 1.9)).toBe(true); expect(f.algaeWarning(3.0, 2.1)).toBe(false);
  expect(f.driftDetected('fc', 2.0, 2.6)).toBe(true); expect(f.driftDetected('ph', 7.5, 7.58)).toBe(false);
});
test('sensorAt interpolates', () => near(f.sensorAt([{ tMs: 0, v: 2 }, { tMs: 10 * f.MIN, v: 3 }], 5 * f.MIN)!, 2.5, 1e-9));
test('connection state', () => {
  expect(f.connectionState(100 * f.MIN, 90 * f.MIN, true)).toBe('online');
  expect(f.connectionState(100 * f.MIN, 50 * f.MIN, true)).toBe('delayed');
  expect(f.connectionState(100 * f.MIN, 10 * f.MIN, true)).toBe('offline');
  expect(f.connectionState(100 * f.MIN, 90 * f.MIN, false)).toBe('paused-no-flow');
});
test('probe life six calendar months', () => {
  const inst = Date.UTC(2026, 0, 31); const { dueMs, used } = f.phProbeLife(inst, inst);
  expect(new Date(dueMs).getUTCFullYear()).toBe(2026); expect(used).toBe(0);
});
test('time in range, percentile, quiet hours, SUS', () => {
  near(f.timeInRange([{ fc: 2, ph: 7.5 }, { fc: 3, ph: 7.5 }, { fc: 2.2, ph: 7.9 }], 2), 1 / 3, 1e-9);
  near(f.percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 9.55, 1e-9);
  expect(f.inQuietHours(23 * 60, 22 * 60, 7 * 60)).toBe(true); expect(f.inQuietHours(12 * 60, 22 * 60, 7 * 60)).toBe(false);
  expect(f.shouldNotify('safety', true, false)).toBe(true); expect(f.shouldNotify('warning', true, true)).toBe(false);
  expect(f.susScore([5, 1, 5, 1, 5, 1, 5, 1, 5, 1])).toBe(100);
});
test('downsample', () => {
  const pts = Array.from({ length: 96 }, (_, i) => ({ tMs: i * 15 * f.MIN, v: i }));
  expect(f.downsample(pts, f.HOUR).length).toBe(24);
});

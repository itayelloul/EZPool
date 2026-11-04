import { HOUR, MIN } from './formulas';
import { previewManualDose } from './manualDose';
import type { DeviceSettings, Dose } from '../data/types';

const settings: DeviceSettings = {
  poolGal: 15000, surface: 'plaster', fcTargetPpm: 2, phTargetLow: 7.2, phTargetHigh: 7.8,
  dailyChlorineLimitMl: 1000, pausedDosing: false, pumpGpm: 75, updatedAt: 0,
};
const NOW = 10 * HOUR;
const dose = (ts: number, chem: Dose['chem'], ml: number): Dose =>
  ({ id: String(ts), ts, chem, ml, status: 'done', reason: 'below_target', manual: false });
const base = { chem: 'chlorine' as const, ml: 300, settings, fc: 1.5, doses: [], nowMs: NOW, onHomeNetwork: true, flowOk: true };

test('allowed chlorine dose reports its ppm rise', () => {
  const p = previewManualDose(base);
  expect(p.allowed).toBe(true);
  expect(p.deltaPpm).toBeCloseTo(0.66, 2);
});

test('pending chlorine and the 10 ppm limit', () => {
  const p = previewManualDose({ ...base, fc: 9.0, doses: [dose(NOW - 10 * MIN, 'chlorine', 400)] });
  expect(p.pendingPpm).toBeGreaterThan(0.8);
  expect(p.reasons).toContain('would_exceed_10_ppm');
});

test('daily cap, 30 minute gap, away from home', () => {
  expect(previewManualDose({ ...base, doses: [dose(NOW - 2 * HOUR, 'chlorine', 800)] }).reasons).toContain('daily_limit');
  expect(previewManualDose({ ...base, doses: [dose(NOW - 10 * MIN, 'acid', 300)] }).reasons).toContain('within_30_min_of_acid');
  expect(previewManualDose({ ...base, chem: 'acid', doses: [dose(NOW - 10 * MIN, 'chlorine', 300)] }).reasons)
    .toContain('within_30_min_of_chlorine');
  expect(previewManualDose({ ...base, onHomeNetwork: false }).allowed).toBe(false);
});

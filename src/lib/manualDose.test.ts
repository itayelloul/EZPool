import { HOUR, MIN } from './formulas';
import { previewBleManualDose, previewManualDose } from './manualDose';
import type { DeviceSettings, Dose } from '../data/types';

const settings: DeviceSettings = {
  poolGal: 15000, surface: 'plaster', fcTargetPpm: 2, phTargetLow: 7.2, phTargetHigh: 7.8,
  dailyChlorineLimitMl: 1000, pausedDosing: false, pumpGpm: 75, updatedAt: 0,
};
const NOW = 10 * HOUR;
const dose = (ts: number, chem: Dose['chem'], ml: number): Dose =>
  ({ id: String(ts), ts, chem, ml, status: 'done', reason: 'below_target', manual: false });
const base = { chem: 'chlorine' as const, ml: 300, settings, fc: 1.5, doses: [], nowMs: NOW, nearby: true, flowOk: true };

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
  expect(previewManualDose({ ...base, nearby: false }).allowed).toBe(false);
});

describe('Bluetooth controller preview', () => {
  const ble = {
    chem: 'chlorine' as const, ml: 1, settings: { ...settings, poolGal: 10, clPct: 8.25 }, settingsOnDevice: true,
    fc: 2, ph: 7.5, doses: [], nowMs: NOW, nearby: true,
  };

  test('shows the chlorine rise from the bleach strength and allows a safe dose', () => {
    const p = previewBleManualDose(ble);
    expect(p).toMatchObject({ allowed: true, reasons: [] });
    expect(p.deltaPpm).toBeCloseTo(2.18, 2); // the firmware's chlorineRisePpm for 1 mL into 10 gal
  });

  test('mirrors the firmware checks it can see', () => {
    expect(previewBleManualDose({ ...ble, ml: 4 }).reasons).toEqual(['cl_too_high']);
    expect(previewBleManualDose({ ...ble, ml: 0.2 }).reasons).toContain('ml_range');
    expect(previewBleManualDose({ ...ble, fc: null }).reasons).toEqual(['cl_sensor']);
    expect(previewBleManualDose({ ...ble, chem: 'acid', ph: null }).reasons).toEqual(['ph_sensor']);
    expect(previewBleManualDose({ ...ble, settingsOnDevice: false }).reasons).toContain('no_settings');
    expect(previewBleManualDose({ ...ble, settings: { ...ble.settings, pausedDosing: true } }).reasons).toContain('paused');
    expect(previewBleManualDose({ ...ble, nearby: false }).reasons).toContain('not_connected');
  });

  test('waits 60 s after any pump run ends, including a prime', () => {
    const prime: Dose = { id: 'p', ts: NOW - 70_000, chem: 'acid', ml: 50, status: 'done', reason: 'manual_prime', manual: true };
    // 50 mL takes 15 s, so it ended 55 s ago.
    expect(previewBleManualDose({ ...ble, doses: [prime] }).reasons).toEqual(['mixing']);
    expect(previewBleManualDose({ ...ble, doses: [prime], nowMs: NOW + 10_000 }).allowed).toBe(true);
  });
});

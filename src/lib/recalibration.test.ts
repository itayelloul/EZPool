import { DAY } from './formulas';
import { driftLevel, needsRecalibration, recalibrationCheck, slopeHealth } from './recalibration';

const t = (ts: number, value: number, sensor: number | null) => ({ ts, value, sensorValueAtTest: sensor });
const NOW = 100 * DAY;

describe('drift from owner tests', () => {
  test('within tolerance is ok; 0.6 ppm FC or 0.11 pH asks for a retest (acceptance 7)', () => {
    expect(driftLevel('fc', [t(NOW, 2.4, 2.0)]).level).toBe('ok');
    expect(driftLevel('fc', [t(NOW, 2.6, 2.0)]).level).toBe('retest');
    expect(driftLevel('ph', [t(NOW, 7.59, 7.5)]).level).toBe('ok');
    expect(driftLevel('ph', [t(NOW, 7.61, 7.5)]).level).toBe('retest');
  });
  test('a second miss within 7 days means recalibrate; 8 days apart does not', () => {
    expect(driftLevel('fc', [t(NOW - 3 * DAY, 2.7, 2.0), t(NOW, 2.6, 2.0)]).level).toBe('recalibrate');
    expect(driftLevel('fc', [t(NOW - 8 * DAY, 2.7, 2.0), t(NOW, 2.6, 2.0)]).level).toBe('retest');
  });
  test('a newest test that agrees clears earlier misses', () => {
    expect(driftLevel('fc', [t(NOW - DAY, 2.7, 2.0), t(NOW, 2.1, 2.0)]).level).toBe('ok');
  });
  test('tests before the last calibration and tests with no sensor value are ignored', () => {
    expect(driftLevel('fc', [t(NOW - 3 * DAY, 2.7, 2.0), t(NOW, 2.6, 2.0)], NOW - 2 * DAY).level).toBe('retest');
    expect(driftLevel('fc', [t(NOW, 2.6, null)]).level).toBe('ok');
  });
});

describe('recalibrationCheck', () => {
  const ph = { kind: 'ph' as const, nowMs: NOW, tests: [], lastCalibrationMs: NOW - 10 * DAY, phSlopePct: 97, phInstalledMs: NOW - 60 * DAY };
  test('a healthy, recently calibrated pH probe is ok', () => {
    expect(recalibrationCheck(ph)).toEqual({ level: 'ok', reasons: [] });
  });
  test('pH calibration is due monthly and when never done', () => {
    expect(recalibrationCheck({ ...ph, lastCalibrationMs: NOW - 31 * DAY }).reasons).toEqual(['calibration_overdue']);
    expect(recalibrationCheck({ ...ph, lastCalibrationMs: undefined })).toEqual({ level: 'recalibrate', reasons: ['never_calibrated'] });
  });
  test('low slope or a 6 month old probe means replace, which outranks recalibrate', () => {
    expect(recalibrationCheck({ ...ph, phSlopePct: 80 }).level).toBe('replace');
    const old = recalibrationCheck({ ...ph, phInstalledMs: NOW - 200 * DAY, lastCalibrationMs: NOW - 40 * DAY });
    expect(old).toEqual({ level: 'replace', reasons: ['calibration_overdue', 'probe_expired'] });
  });
  test('the chlorine sensor is factory calibrated: only drift applies', () => {
    expect(recalibrationCheck({ kind: 'fc', nowMs: NOW, tests: [] }).level).toBe('ok');
    const c = recalibrationCheck({ kind: 'fc', nowMs: NOW, tests: [t(NOW - DAY, 2.8, 2.0), t(NOW, 2.7, 2.0)] });
    expect(c).toEqual({ level: 'recalibrate', reasons: ['drift_repeated'] });
    expect(needsRecalibration(c)).toBe(true);
    expect(needsRecalibration(recalibrationCheck({ kind: 'fc', nowMs: NOW, tests: [t(NOW, 2.7, 2.0)] }))).toBe(false);
  });
});

test('slope health', () => {
  expect(slopeHealth(97).ok).toBe(true);
  expect(slopeHealth(80)).toEqual({ ok: false, text: expect.stringMatching(/80%.*Replace the probe/) });
});

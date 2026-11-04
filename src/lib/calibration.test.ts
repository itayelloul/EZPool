import { DAY } from './formulas';
import { calibrationDue, isStable, probeHealth } from './calibration';

test('stable needs 4+ samples in 10 s spanning under 5 mV', () => {
  const s = (mvs: number[]) => mvs.map((mv, i) => ({ tMs: i * 2000, mv }));
  expect(isStable(s([1500, 1502, 1501, 1503]), 6000)).toBe(true);
  expect(isStable(s([1500, 1506, 1501, 1503]), 6000)).toBe(false);
  expect(isStable(s([1500, 1501]), 2000)).toBe(false);
  expect(isStable(s([1400, 1500, 1501, 1502, 1501, 1500, 1502]), 12000)).toBe(true); // old sample aged out
});

test('probe health and monthly calibration', () => {
  expect(probeHealth(0.97).ok).toBe(true);
  expect(probeHealth(0.8)).toEqual({ ok: false, text: expect.stringMatching(/80%.*Replace the probe/) });
  expect(calibrationDue(undefined, 0)).toBe(true);
  expect(calibrationDue(0, 31 * DAY)).toBe(true);
  expect(calibrationDue(0, 10 * DAY)).toBe(false);
});

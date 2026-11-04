import { DAY, HOUR, daysOfSupplyLeft, mlToGal, timeInRange, trailingDailyUseMl } from '../../lib/formulas';
import { computeRollups } from '../../lib/rollups';
import { generateMockDb } from './generate';
import { scriptedEvents } from './simulator';

const NOW = new Date(2026, 10, 3, 19, 40).getTime(); // local time, so pump schedule and events are stable
const db = generateMockDb('demo-device', NOW);
const ev = scriptedEvents(NOW);

test('deterministic for the same anchor and seed', () => {
  const again = generateMockDb('demo-device', NOW);
  expect(again.readings).toEqual(db.readings);
  expect(again.doses).toEqual(db.doses);
});

test('readings only while flow is detected, with the scripted outage gap', () => {
  expect(db.readings.every(r => r.flowOk)).toBe(true);
  expect(db.readings.some(r => r.sampleTs >= ev.flowLossFrom && r.sampleTs < ev.flowLossTo)).toBe(false);
  expect(db.readings.some(r => new Date(r.sampleTs).getHours() < 6)).toBe(false);
  expect(db.readings.length).toBeGreaterThan(30 * 70);
});

test('scripted alerts and doses are present', () => {
  const keys = db.alerts.map(a => a.key);
  expect(keys).toContain('flow_lost');
  expect(keys).toContain('sensor_drift_fc');
  expect(db.alerts.filter(a => a.key === 'algae_overnight_drop')).toHaveLength(1);
  const reasons = new Set(db.doses.map(d => d.reason));
  for (const r of ['below_target', 'ph_high_correction', 'skipped_no_flow', 'preemptive_heat'] as const) {
    expect(reasons).toContain(r);
  }
});

test('chemistry stays in a realistic, safe band', () => {
  expect(Math.max(...db.readings.map(r => r.fc))).toBeLessThan(10);
  const tir = timeInRange(db.readings, db.device.settings.fcTargetPpm);
  expect(tir).toBeGreaterThan(0.5);
  const ph = db.readings.map(r => r.ph);
  expect(Math.min(...ph)).toBeGreaterThan(7.1);
  expect(Math.max(...ph)).toBeLessThan(7.9);
});

test('chemical use is near the report baseline (report: 3.5 to 4 gal a week at 20,000 gal and 3 ppm/day; mock pool is 15,000 gal at about 2 ppm/day)', () => {
  const cl = db.doses.filter(d => d.chem === 'chlorine' && d.status === 'done').map(d => ({ tMs: d.ts, ml: d.ml }));
  const galPerWeek = mlToGal(trailingDailyUseMl(cl, NOW) * 7);
  expect(galPerWeek).toBeGreaterThan(1);
  expect(galPerWeek).toBeLessThan(6);
  const days = daysOfSupplyLeft({
    capacityGal: 12.5, reserveGal: 1, pumpedSinceRefillMl: db.device.supply.chlorine.pumpedSinceRefillMl,
    dailyUseMl: trailingDailyUseMl(cl, NOW), lowSwitchTripped: db.device.status.chlorineLow,
  });
  expect(days).toBeGreaterThan(0);
});

test('every done dose gets an after reading about 30 minutes later', () => {
  const old = db.doses.filter(d => d.status === 'done' && d.ts < NOW - 2 * HOUR && d.ts > NOW - 5 * DAY);
  expect(old.length).toBeGreaterThan(0);
  expect(old.every(d => d.fcAfter != null)).toBe(true);
});

test('rollups cover every day with readings', () => {
  const rollups = computeRollups(db.readings, db.doses, 2, db.user.tz);
  expect(rollups.length).toBeGreaterThanOrEqual(30);
  expect(rollups.every(r => r.nInRange <= r.nReadings)).toBe(true);
});

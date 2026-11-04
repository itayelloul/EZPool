import * as f from './formulas';
const near = (a: number, b: number, tol: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(tol);

test('chlorine dose 0.5 ppm, 20,000 gal, 12.5% = 303 mL (Section 6.2)', () => near(f.chlorineDoseMl(0.5, 20000, 12.5), 302.8, 0.2));
test('pulse grows to about 370 mL at about 10.2% strength', () => near(f.chlorineDoseMl(0.5, 20000, 10.2), 371, 2));
test('0.5 ppm pulse runs about 3 min at 100 mL/min', () => near(f.pumpRunSeconds(302.8) / 60, 3.03, 0.02));
test('acid 7.7 -> 7.5 in 20,000 gal is inside 330-403 mL and drops TA about 2.5 ppm', () => {
  const v = f.acidDoseMl(0.2, 20000, 80);
  expect(v).toBeGreaterThan(330); expect(v).toBeLessThan(403);
  near(f.taDropFromAcidMl(v, 20000), 2.5, 0.01);
});
test('fc rise inverse', () => near(f.fcRiseFromMl(302.8, 20000, 12.5), 0.5, 0.001));
test('bin strength after 30 days at 82 F about 9.4-9.6%', () => {
  const c = f.chlorineStrengthAfterDays(12.5, 30, 82);
  expect(c).toBeGreaterThan(9.2); expect(c).toBeLessThan(9.8);
});
test('half-lives 180 d at 77 F and 48 d at 95 F', () => {
  near(f.chlorineStrengthAfterDays(12.5, 180, 77), 6.25, 0.05);
  near(f.chlorineStrengthAfterDays(12.5, 48, 95), 6.25, 0.05);
});
test('delivery delay about 4.16 s', () => near(f.deliveryDelayS(), 4.16, 0.01));
test('worst-case reading age 940 s (Cl) and 970 s (pH)', () => {
  expect(f.worstCaseReadingAgeS(30)).toBe(940); expect(f.worstCaseReadingAgeS(60)).toBe(970);
});
test('time constant 24.7 h, sampling at most 2.5 h', () => {
  near(f.fcTimeConstantH(), 24.66, 0.02); near(f.maxSampleIntervalH(f.fcTimeConstantH()), 2.47, 0.01);
});
test('mixing times 100/375/800 min and shares 26/7.7/3.7 %', () => {
  expect([5000 / 50, 15000 / 40, 20000 / 25].map((x, i) => f.mixingTimeMin([5000, 15000, 20000][i], [50, 40, 25][i]))).toEqual([100, 375, 800]);
  near(f.mixedFraction(30, 100), 0.259, 0.001); near(f.mixedFraction(30, 375), 0.077, 0.001); near(f.mixedFraction(30, 800), 0.037, 0.001);
});
test('simulation reproduces Figure D-5', () => {
  const a = f.simulateShortfall(100, false), b = f.simulateShortfall(375, false), c = f.simulateShortfall(800, false);
  expect([a.doses, b.doses, c.doses]).toEqual([3, 6, 9]);
  near(a.overshoot, 1.1, 0.06); near(b.overshoot, 2.8, 0.06); near(c.overshoot, 4.4, 0.06);
  const p = f.simulateShortfall(375, true); expect(p.doses).toBe(1); near(p.overshoot, 0, 1e-6);
});
test('pending dose decays', () => {
  const t0 = 0; const pend = f.pendingPpm([{ tMs: t0, deltaPpm: 1 }], 30 * f.MIN, 100); near(pend, Math.exp(-0.3), 1e-9);
  expect(f.planChlorineDeltaPpm(1.0, 2.0, pend)).toBe(0); // 1.0 + 0.74 pending vs 2.0 target -> shortfall 0.26 < 0.5 deadband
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
test('pH library defaults give pH 7 at 1500 mV and 4 at 2032 mV; slope efficiency about 100%', () => {
  near(f.phFromVoltage(1500), 7, 1e-9); near(f.phFromVoltage(2032), 4, 1e-9);
  near(f.phSlopeEfficiency(), 1.0, 0.01);
  expect(f.classifyPhBuffer(1500)).toBe(7); expect(f.classifyPhBuffer(2032)).toBe(4); expect(f.classifyPhBuffer(1750)).toBeNull();
});
test('chlorine two-point example m=0.885 o=-0.106', () => {
  const { m, o } = f.chlorineTwoPoint(0.12, 0, 2.38, 2.0); near(m, 0.885, 0.001); near(o, -0.106, 0.001);
  near(f.applyChlorineCorrection(0.12, m, o), 0, 1e-9); near(f.applyChlorineCorrection(2.38, m, o), 2.0, 1e-9);
  const one = f.chlorineOnePoint(1, 0, 2.4, 2.0); near(f.applyChlorineCorrection(2.4, one.m, one.o), 2.0, 1e-9);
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
test('manual dose gate', () => {
  const base = { fc: 2, pendingPpm: 0, deltaPpm: 0.5, flowOk: true, lastAcidMs: null, nowMs: 1e9, onHomeNetwork: true, paused: false };
  expect(f.manualChlorineGate(base).allowed).toBe(true);
  expect(f.manualChlorineGate({ ...base, fc: 9.8 }).reasons).toContain('would_exceed_10_ppm');
  expect(f.manualChlorineGate({ ...base, lastAcidMs: 1e9 - 10 * f.MIN }).reasons).toContain('within_30_min_of_acid');
  expect(f.manualChlorineGate({ ...base, onHomeNetwork: false }).allowed).toBe(false);
});
test('downsample', () => {
  const pts = Array.from({ length: 96 }, (_, i) => ({ tMs: i * 15 * f.MIN, v: i }));
  expect(f.downsample(pts, f.HOUR).length).toBe(24);
});

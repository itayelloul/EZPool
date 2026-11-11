/** The report's dosing and calibration numbers, reproduced by the firmware reference model (Build Plan Section 9.1). */
import * as f from '../../lib/formulas';
import * as fw from './firmwareModel';
const near = (a: number, b: number, tol: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(tol);

test('chlorine dose 0.5 ppm, 20,000 gal, 12.5% = 303 mL (Section 6.2)', () => near(fw.chlorineDoseMl(0.5, 20000, 12.5), 302.8, 0.2));
test('pulse grows to about 370 mL at about 10.2% strength', () => near(fw.chlorineDoseMl(0.5, 20000, 10.2), 371, 2));
test('0.5 ppm pulse runs about 3 min at 100 mL/min', () => near(fw.pumpRunSeconds(302.8) / 60, 3.03, 0.02));
test('acid 7.7 -> 7.5 in 20,000 gal is inside 330-403 mL and drops TA about 2.5 ppm', () => {
  const v = fw.acidDoseMl(0.2, 20000, 80);
  expect(v).toBeGreaterThan(330); expect(v).toBeLessThan(403);
  near(fw.taDropFromAcidMl(v, 20000), 2.5, 0.01);
});
test('fc rise inverse', () => near(fw.fcRiseFromMl(302.8, 20000, 12.5), 0.5, 0.001));
test('bin strength after 30 days at 82 F about 9.4-9.6%', () => {
  const c = fw.chlorineStrengthAfterDays(12.5, 30, 82);
  expect(c).toBeGreaterThan(9.2); expect(c).toBeLessThan(9.8);
});
test('half-lives 180 d at 77 F and 48 d at 95 F', () => {
  near(fw.chlorineStrengthAfterDays(12.5, 180, 77), 6.25, 0.05);
  near(fw.chlorineStrengthAfterDays(12.5, 48, 95), 6.25, 0.05);
});
test('mixing times 100/375/800 min and shares 26/7.7/3.7 %', () => {
  expect([5000 / 50, 15000 / 40, 20000 / 25].map((x, i) => fw.mixingTimeMin([5000, 15000, 20000][i], [50, 40, 25][i]))).toEqual([100, 375, 800]);
  near(fw.mixedFraction(30, 100), 0.259, 0.001); near(fw.mixedFraction(30, 375), 0.077, 0.001); near(fw.mixedFraction(30, 800), 0.037, 0.001);
});
test('simulation reproduces Figure D-5', () => {
  const a = fw.simulateShortfall(100, false), b = fw.simulateShortfall(375, false), c = fw.simulateShortfall(800, false);
  expect([a.doses, b.doses, c.doses]).toEqual([3, 6, 9]);
  near(a.overshoot, 1.1, 0.06); near(b.overshoot, 2.8, 0.06); near(c.overshoot, 4.4, 0.06);
  const p = fw.simulateShortfall(375, true); expect(p.doses).toBe(1); near(p.overshoot, 0, 1e-6);
});
test('pending dose decays', () => {
  const t0 = 0; const pend = fw.pendingPpm([{ tMs: t0, deltaPpm: 1 }], 30 * f.MIN, 100); near(pend, Math.exp(-0.3), 1e-9);
  expect(fw.planChlorineDeltaPpm(1.0, 2.0, pend)).toBe(0); // 1.0 + 0.74 pending vs 2.0 target -> shortfall 0.26 < 0.5 deadband
});
test('pH library defaults give pH 7 at 1500 mV and 4 at 2032 mV; slope efficiency about 100%', () => {
  near(fw.phFromVoltage(1500), 7, 1e-9); near(fw.phFromVoltage(2032), 4, 1e-9);
  near(fw.phSlopeEfficiency(), 1.0, 0.01);
  expect(fw.classifyPhBuffer(1500)).toBe(7); expect(fw.classifyPhBuffer(2032)).toBe(4); expect(fw.classifyPhBuffer(1750)).toBeNull();
});
test('chlorine two-point example m=0.885 o=-0.106', () => {
  const { m, o } = fw.chlorineTwoPoint(0.12, 0, 2.38, 2.0); near(m, 0.885, 0.001); near(o, -0.106, 0.001);
  near(fw.applyChlorineCorrection(0.12, m, o), 0, 1e-9); near(fw.applyChlorineCorrection(2.38, m, o), 2.0, 1e-9);
  const one = fw.chlorineOnePoint(1, 0, 2.4, 2.0); near(fw.applyChlorineCorrection(2.4, one.m, one.o), 2.0, 1e-9);
});
test('manual dose gate', () => {
  const base = { fc: 2, pendingPpm: 0, deltaPpm: 0.5, flowOk: true, lastAcidMs: null, nowMs: 1e9, onHomeNetwork: true, paused: false };
  expect(fw.manualChlorineGate(base).allowed).toBe(true);
  expect(fw.manualChlorineGate({ ...base, fc: 9.8 }).reasons).toContain('would_exceed_10_ppm');
  expect(fw.manualChlorineGate({ ...base, lastAcidMs: 1e9 - 10 * f.MIN }).reasons).toContain('within_30_min_of_acid');
  expect(fw.manualChlorineGate({ ...base, onHomeNetwork: false }).allowed).toBe(false);
});
/**
 * Reference model of the firmware's dosing and calibration math (Team 9 Report 2, Sections 6.2, 6.4, 6.11, 6.15).
 *
 * The Arduino owns all of this: it computes every dose and applies its own sensor calibration. The app never
 * imports this file (src/constraints.test.ts enforces it). It is used by:
 *  - the mock device (src/data/mock/simulator.ts, src/net/mockLocal.ts), which stands in for the Arduino, and
 *  - the firmware owner, as the tested spec to port to C++ (firmwareModel.test.ts holds the report's numbers).
 */
import { MIN, SPEC, fToC, galToL } from '../../lib/formulas';

// ---------------------------------------------------------------- dose volumes (Section 6.2, eq. 6.2)
/** Volume of liquid chlorine in mL that raises free chlorine by deltaFcPpm. Eq. 6.2:
 *  V = (dFC * Vpool_L) / (10 * Ctank_percent). Example: 0.5 ppm, 20,000 gal, 12.5% -> 302.8 mL. */
export function chlorineDoseMl(deltaFcPpm: number, poolGal: number, strengthPct: number): number {
  if (strengthPct <= 0) throw new Error('strengthPct must be > 0');
  return (deltaFcPpm * galToL(poolGal)) / (10 * strengthPct);
}
/** Inverse: ppm gained from a pumped volume (fully mixed). */
export function fcRiseFromMl(volMl: number, poolGal: number, strengthPct: number): number {
  return (volMl * 10 * strengthPct) / galToL(poolGal);
}
/**
 * Acid volume for a pH drop. The report gives only the worked example (pH 7.7 -> 7.5 at TA 80, CYA 40,
 * 20,000 gal needs 330 to 403 mL of 31.45% acid and lowers TA about 2.5 ppm). Strong-acid basis:
 * 31.45% HCl, density about 1.16 g/mL -> about 10 meq/mL. 2.5 ppm TA = 0.05 meq/L -> 378 mL in 75,708 L.
 * PROPOSED: scale that example linearly with dPH and with TA/80. Replace with a gain measured on the prototype.
 */
export const ACID_MEQ_PER_ML = 10.0;
export function acidDoseMl(deltaPhDrop: number, poolGal: number, taPpm = 80): number {
  const taDropPpm = 2.5 * (deltaPhDrop / 0.2) * (taPpm / 80); // PROPOSED scaling of the 7.7->7.5 example
  const meq = (taDropPpm / 50) * galToL(poolGal);
  return meq / ACID_MEQ_PER_ML;
}
export const taDropFromAcidMl = (volMl: number, poolGal: number) =>
  ((volMl * ACID_MEQ_PER_ML) / galToL(poolGal)) * 50;
/** Pump run time in seconds for a volume at a flow rate (default 100 mL/min, Table B-3). */
export function pumpRunSeconds(volMl: number, flowMlMin = SPEC.pumpFlowMlMin): number {
  return (volMl / flowMlMin) * 60;
}
/** Largest chlorine increase (ppm) that keeps predicted FC at or below the 10 ppm limit. */
export function maxSafeChlorineDeltaPpm(fcPpm: number, pendingPpm = 0, limit = SPEC.fcOverdoseLimitPpm): number {
  return Math.max(0, limit - fcPpm - pendingPpm);
}

// ---------------------------------------------------------------- chlorine bin strength (Section 6.2)
/**
 * n-th order decay with Arrhenius temperature term, constant temperature closed form:
 *   dC/dt = -k(T) C^n  ->  C(t) = (C0^(1-n) + (n-1) k t)^(1/(1-n)),  k(T) = k25 * exp(-Ea/R * (1/T - 1/T25))
 * The report fitted n = 3.19 (max error 0.09 percentage points) but does not print k or Ea. FALLBACK values here
 * are derived from the two published half-lives (12.5% chlorine: 180 days at 77 F, 48 days at 95 F). They give
 * 9.4% after 30 days at 82 F versus the report's 9.6% (the report used a varying bin temperature).
 * Replace DECAY with the constants from the team's dosing spreadsheet when available.
 */
const R_GAS = 8.314462;
export const DECAY = (() => {
  const n = 3.19;
  const c0 = 12.5;
  const T25 = 298.15;
  const T35 = 308.15;
  const Ea = (R_GAS * Math.log(180 / 48)) / (1 / T25 - 1 / T35); // J/mol, about 101 kJ/mol
  const k25 = (2 ** (n - 1) - 1) / ((n - 1) * 180 * c0 ** (n - 1)); // per day, percent units
  return { n, Ea, k25, T25 };
})();
export function decayRatePerDay(tempF: number): number {
  const T = fToC(tempF) + 273.15;
  return DECAY.k25 * Math.exp((-DECAY.Ea / R_GAS) * (1 / T - 1 / DECAY.T25));
}
export function chlorineStrengthAfterDays(c0Pct: number, days: number, tempF: number): number {
  const { n } = DECAY;
  const k = decayRatePerDay(tempF);
  return (c0Pct ** (1 - n) + (n - 1) * k * days) ** (1 / (1 - n));
}
/** Piecewise version for a varying temperature: array of {days, tempF} steps applied in order. */
export function chlorineStrengthVariable(c0Pct: number, steps: { days: number; tempF: number }[]): number {
  return steps.reduce((c, s) => chlorineStrengthAfterDays(c, s.days, s.tempF), c0Pct);
}

// ---------------------------------------------------------------- mixing and pending dose (Section 6.4, Figure D-5)
/** Turnover time T = V / Q in minutes, V in gallons, Q = pool pump flow in gpm. */
export const mixingTimeMin = (poolGal: number, pumpGpm: number) => poolGal / pumpGpm;
/** Default pump flow when the owner does not enter one: 8 hour turnover (PROPOSED default). */
export const defaultPumpGpm = (poolGal: number) => poolGal / 480;
/** Share of a dose the probe has seen after t minutes: phi = 1 - exp(-t/T). */
export const mixedFraction = (tMin: number, TMin: number) => 1 - Math.exp(-tMin / TMin);
export interface DoseEvent { tMs: number; deltaPpm: number }
/** Chlorine added but not yet visible at the probe: sum d_i * exp(-(now - t_i)/T). */
export function pendingPpm(doses: DoseEvent[], nowMs: number, TMin: number): number {
  return doses.reduce((s, d) => s + d.deltaPpm * Math.exp(-(nowMs - d.tMs) / MIN / TMin), 0);
}
/** Dose size that tracks pending chemical: shortfall = target - (reading + pending). Returns 0 inside the deadband. */
export function planChlorineDeltaPpm(
  fcReading: number, targetPpm: number, pending: number, deadbandPpm = SPEC.fcToleranceAppPpm,
): number {
  const shortfall = targetPpm - (fcReading + pending);
  return shortfall > deadbandPpm ? shortfall : 0;
}
/** Reproduces Figure D-5: shortfall of 1 ppm, dose every 30 min. Returns doses, ppm added and overshoot. */
export function simulateShortfall(TMin: number, trackPending: boolean, shortfall = 1, stepMin = 30) {
  const doses: { t: number; a: number }[] = [];
  for (let step = 0, t = 0; step < 400; step++, t += stepMin) {
    const seen = doses.reduce((s, d) => s + d.a * (1 - Math.exp(-(t - d.t) / TMin)), 0);
    const pend = doses.reduce((s, d) => s + d.a * Math.exp(-(t - d.t) / TMin), 0);
    if (seen >= shortfall - 1e-6) break;
    const need = shortfall - (trackPending ? seen + pend : seen);
    if (need > 1e-6) doses.push({ t, a: need });
    if (trackPending && doses.length >= 1 && need <= 1e-6) break;
  }
  const added = doses.reduce((s, d) => s + d.a, 0);
  return { doses: doses.length, added, overshoot: added - shortfall };
}

// ---------------------------------------------------------------- sensor calibration (Section 6.11)
/**
 * pH two-point calibration, matching the DFRobot_PH library used on the Uno (Section 7.3). Voltages are millivolts
 * at the Uno ADC; the library centers on 1500 mV and divides by 3. Defaults are the library's.
 *   slope = (7.0 - 4.0) / ((v7 - 1500)/3 - (v4 - 1500)/3);  intercept = 7.0 - slope * (v7 - 1500)/3
 *   pH = slope * (v - 1500)/3 + intercept
 * Buffer auto-detect windows from the library: 7.0 buffer 1322..1678 mV, 4.0 buffer 1854..2210 mV (verify in source).
 */
export const PH_DEFAULT_V7 = 1500;
export const PH_DEFAULT_V4 = 2032;
export function phFromVoltage(vMv: number, v7 = PH_DEFAULT_V7, v4 = PH_DEFAULT_V4): number {
  const slope = (7.0 - 4.0) / ((v7 - 1500) / 3 - (v4 - 1500) / 3);
  const intercept = 7.0 - slope * ((v7 - 1500) / 3);
  return slope * ((vMv - 1500) / 3) + intercept;
}
export function classifyPhBuffer(vMv: number): 7 | 4 | null {
  if (vMv > 1322 && vMv < 1678) return 7;
  if (vMv > 1854 && vMv < 2210) return 4;
  return null;
}
/** Electrode slope efficiency: measured mV per pH over the Nernst slope (59.16 mV/pH at 25 C). PROPOSED: replace below 85%. */
export function phSlopeEfficiency(v7 = PH_DEFAULT_V7, v4 = PH_DEFAULT_V4, tempC = 25): number {
  const measured = (v4 - v7) / 3 / 3; // mV at the probe per pH unit between buffers 7 and 4
  const nernst = 0.19841 * (tempC + 273.15);
  return measured / nernst;
}
/**
 * Chlorine sensor correction through the SEN0712 Modbus slope and deviation registers (1010H-1013H):
 *   corrected = m * raw + o.  PROPOSED order of operations: the DFRobot wiki does not state it, so verify on hardware.
 * Two-point (0 ppm reference and about 2 ppm reference): m = (c2 - c0) / (r2 - r0); o = c0 - m * r0.
 * One-point (Add Test toggle): keep m, set o_new = o_old + (test - reading).
 */
export function chlorineTwoPoint(r0: number, c0: number, r2: number, c2: number) {
  const m = (c2 - c0) / (r2 - r0);
  return { m, o: c0 - m * r0 };
}
export const chlorineOnePoint = (mOld: number, oOld: number, sensorReading: number, testValue: number) =>
  ({ m: mOld, o: oOld + (testValue - sensorReading) });
export const applyChlorineCorrection = (raw: number, m: number, o: number) => m * raw + o;

// ---------------------------------------------------------------- manual dose pre-check (app side preview only)
export interface DoseGate {
  allowed: boolean; reasons: string[];
}
/** The app previews this; the Uno re-checks every rule and is the only authority. */
export function manualChlorineGate(a: {
  fc: number; pendingPpm: number; deltaPpm: number; flowOk: boolean; lastAcidMs: number | null; nowMs: number;
  onHomeNetwork: boolean; paused: boolean; dailyCapMl?: number; todayMl?: number; volMl?: number;
}): DoseGate {
  const r: string[] = [];
  if (!a.onHomeNetwork) r.push('not_on_home_network');
  if (!a.flowOk) r.push('no_flow');
  if (a.paused) r.push('paused');
  if (a.lastAcidMs != null && a.nowMs - a.lastAcidMs < SPEC.dosingSeparationMin * MIN) r.push('within_30_min_of_acid');
  if (a.fc + a.pendingPpm + a.deltaPpm > SPEC.fcOverdoseLimitPpm) r.push('would_exceed_10_ppm');
  if (a.dailyCapMl != null && (a.todayMl ?? 0) + (a.volMl ?? 0) > a.dailyCapMl) r.push('daily_limit');
  return { allowed: r.length === 0, reasons: r };
}

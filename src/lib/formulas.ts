/**
 * EZ Pool formulas and logic (pure functions, no I/O).
 * Source of every constant: Team 9 Report 2 (section and table noted inline).
 * Constants marked PROPOSED are NOT in the report; the team must confirm them.
 * Copy this file to src/lib/formulas.ts in the app. It has no dependencies.
 */

// ---------------------------------------------------------------- units
export const L_PER_GAL = 3.785411784;
export const ML_PER_FLOZ = 29.5735295625;
export const galToL = (gal: number) => gal * L_PER_GAL;
export const lToGal = (l: number) => l / L_PER_GAL;
export const fToC = (f: number) => (f - 32) / 1.8;
export const cToF = (c: number) => c * 1.8 + 32;
export const mlToFlOz = (ml: number) => ml / ML_PER_FLOZ;
export const mlToGal = (ml: number) => ml / 1000 / L_PER_GAL;
/** 1 ppm of free chlorine = 1 mg/L. */
export const MIN = 60_000; // ms per minute
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

// ---------------------------------------------------------------- constants (report values)
export const SPEC = {
  fcRangePpm: [0, 10] as const, // Table B-3
  fcToleranceAppPpm: 0.5, // Table B-3 (measurement and dosing)
  phRange: [6.5, 8.5] as const, // Table B-3 measurement range
  phTarget: [7.2, 7.8] as const, // Table B-3 / FR safety
  fcDefaultTargetPpm: [1, 3] as const, // HOQ target
  fcOverdoseLimitPpm: 10, // Table B-3 safety
  sampleIntervalMin: 15, // Table B-3
  dosingSeparationMin: 30, // Table B-3, hard lower limit
  pumpFlowMlMin: 100, // Table B-3 (+/-10)
  pumpFlowTolMlMin: 10,
  chlorineTankGal: 12.5,
  acidTankGal: 1,
  chlorineReserveGal: 1, // Table 6.2: bin hits 1 gal reserve on day 22
  acidReserveGal: 0.25, // Table 6.2: jug hits 0.25 gal reserve on day 24
  refillAlertDaysLeft: 3, // Table B-1
  readingAgeMaxMin: 30, // Table D-6 (proposed target)
  deliveryP95MaxS: 60, // Table D-6 (proposed target)
  screenCachedP95S: 1, // Table D-6 (proposed target)
  screenFreshP95S: 5, // Table D-6 (proposed target)
  alertWithinMin: 15, // Table B-1
  algaeDropPpm: 1, // Table B-3
  driftFcPpm: 0.5, // Table B-3
  driftPh: 0.1, // Table B-3
  phProbeLifeMonths: 6, // Table B-3
  poolGalRange: [5000, 20000] as const, // Table B-3
  enclosureToPoolMaxFt: 50, // Table B-3
  acidStrengthPct: 31.45, // Section 6.2
  chlorineStrengthFreshPct: 12.5, // Section 6.2
  chlorineStrengthMinPct: 10, // Table B-3 accepts 10 to 12.5%
};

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

// ---------------------------------------------------------------- timing (Figure D-5)
/** Delivery delay terms in seconds. Network terms are EXAMPLE values until measured on the prototype. */
export function deliveryDelayS(opts?: Partial<Record<'uart'|'chlorine'|'ph'|'connect'|'publish'|'relay'|'push'|'redraw', number>>) {
  const o = { ph: 0.0067, chlorine: 0.24, uart: 0.0087, connect: 1.5, publish: 0.1, relay: 0.2, push: 2, redraw: 0.1, ...opts };
  return o.ph + o.chlorine + o.uart + o.connect + o.publish + o.relay + o.push + o.redraw;
}
/** Worst-case age of a displayed reading in seconds: sample interval + sensor response + delivery budget. */
export const worstCaseReadingAgeS = (sensorResponseS: number, intervalS = 900, deliveryBudgetS = 10) =>
  intervalS + sensorResponseS + deliveryBudgetS;
/** FC decay time constant in hours from "3 to 2 ppm in 10 h". */
export const fcTimeConstantH = (fromPpm = 3, toPpm = 2, hours = 10) => hours / Math.log(fromPpm / toPpm);
/** Required sampling interval: at least 10 times faster than the time constant. */
export const maxSampleIntervalH = (tauH: number) => tauH / 10;

// ---------------------------------------------------------------- supply estimate (Table 6.2, FR7 and Section 7.2)
export interface TankState {
  capacityGal: number; reserveGal: number;
  /** Volume pumped since the last confirmed refill, in mL (sum of dose log). */
  pumpedSinceRefillMl: number;
  /** Trailing usage in mL/day (EWMA or 7 day mean). */
  dailyUseMl: number;
  lowSwitchTripped: boolean;
}
export function remainingGal(t: TankState): number {
  return Math.max(0, t.capacityGal - mlToGal(t.pumpedSinceRefillMl));
}
/** Days until the tank reaches its reserve volume. If the low-limit switch has tripped, cap at the alert threshold. */
export function daysOfSupplyLeft(t: TankState): number {
  const usable = Math.max(0, remainingGal(t) - t.reserveGal);
  const perDayGal = mlToGal(t.dailyUseMl);
  let days = perDayGal > 0 ? usable / perDayGal : Infinity;
  if (t.lowSwitchTripped) days = Math.min(days, SPEC.refillAlertDaysLeft);
  return days;
}
export const needsRefillAlert = (t: TankState) => t.lowSwitchTripped || daysOfSupplyLeft(t) <= SPEC.refillAlertDaysLeft;
/** Trailing mean daily use from dose volumes (mL) with timestamps, over a window of days. */
export function trailingDailyUseMl(doses: { tMs: number; ml: number }[], nowMs: number, windowDays = 7): number {
  const from = nowMs - windowDays * DAY;
  return doses.filter(d => d.tMs >= from && d.tMs <= nowMs).reduce((s, d) => s + d.ml, 0) / windowDays;
}

// ---------------------------------------------------------------- alerts and checks
export type Severity = 'safety' | 'warning' | 'info';
/** Algae warning (Table B-3): FC fell more than 1 ppm between the last reading before the pump stopped and the
 *  first reading after it restarted, with no chlorine added in between. */
export function algaeWarning(lastBeforeStopPpm: number, firstAfterRestartPpm: number, addedBetweenPpm = 0): boolean {
  return lastBeforeStopPpm + addedBetweenPpm - firstAfterRestartPpm > SPEC.algaeDropPpm;
}
/** Drift check (Table B-3): sensor and owner test differ by more than 0.5 ppm FC or 0.1 pH. */
export function driftDetected(kind: 'fc' | 'ph', sensor: number, test: number): boolean {
  const lim = kind === 'fc' ? SPEC.driftFcPpm : SPEC.driftPh;
  return Math.abs(sensor - test) > lim + 1e-9;
}
/** Linear interpolation of the sensor series at the time of an owner test (readings sorted by time). */
export function sensorAt(series: { tMs: number; v: number }[], tMs: number, maxGapMs = 30 * MIN): number | null {
  if (!series.length) return null;
  let lo: typeof series[0] | undefined; let hi: typeof series[0] | undefined;
  for (const p of series) { if (p.tMs <= tMs) lo = p; if (p.tMs >= tMs) { hi = p; break; } }
  if (lo && hi && lo.tMs === hi.tMs) return lo.v;
  if (lo && hi) return hi.tMs - lo.tMs > maxGapMs ? null : lo.v + ((hi.v - lo.v) * (tMs - lo.tMs)) / (hi.tMs - lo.tMs);
  const near = lo ?? hi!;
  return Math.abs(near.tMs - tMs) <= maxGapMs ? near.v : null;
}
export type ConnectionState = 'online' | 'delayed' | 'offline' | 'paused-no-flow';
/** PROPOSED thresholds: device heartbeat every 15 min; delayed after 30 min (reading-age target), offline after 60. */
export function connectionState(nowMs: number, lastSeenMs: number, flowOk: boolean): ConnectionState {
  const age = (nowMs - lastSeenMs) / MIN;
  if (age > 60) return 'offline';
  if (!flowOk) return 'paused-no-flow';
  return age > SPEC.readingAgeMaxMin ? 'delayed' : 'online';
}
export const nextCheckMs = (lastSampleMs: number) => lastSampleMs + SPEC.sampleIntervalMin * MIN;
export const readingAgeMin = (nowMs: number, sampleMs: number) => (nowMs - sampleMs) / MIN;

// ---------------------------------------------------------------- probe life and calibration
/** pH probe replacement reminder: 6 calendar months after install. Returns due date and life used (0..1+). */
export function phProbeLife(installedMs: number, nowMs: number) {
  const d = new Date(installedMs);
  const due = new Date(d); due.setMonth(due.getMonth() + SPEC.phProbeLifeMonths);
  return { dueMs: due.getTime(), used: (nowMs - installedMs) / (due.getTime() - installedMs) };
}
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

// ---------------------------------------------------------------- statistics for the app screens
/** Share of samples in range: FC within +/- tol of target and pH inside the band. Table D-6 time in range. */
export function timeInRange(
  samples: { fc: number; ph: number }[], fcTarget: number, fcTol = SPEC.fcToleranceAppPpm, phBand = SPEC.phTarget,
): number {
  if (!samples.length) return NaN;
  const ok = samples.filter(s => Math.abs(s.fc - fcTarget) <= fcTol && s.ph >= phBand[0] && s.ph <= phBand[1]).length;
  return ok / samples.length;
}
/** Percentile with linear interpolation (for p50 and p95 of reading age, delivery and screen times). */
export function percentile(values: number[], p: number): number {
  if (!values.length) return NaN;
  const a = [...values].sort((x, y) => x - y);
  const idx = (p / 100) * (a.length - 1);
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return a[lo] + (a[hi] - a[lo]) * (idx - lo);
}
/** Bucket sizes for chart ranges (Trends screen): keeps every chart under about 400 points. */
export const TREND_RANGES = {
  '24h': { spanMs: DAY, bucketMs: 15 * MIN }, // 96 points, raw
  '7d': { spanMs: 7 * DAY, bucketMs: HOUR }, // 168
  '30d': { spanMs: 30 * DAY, bucketMs: 4 * HOUR }, // 180
  '1y': { spanMs: 365 * DAY, bucketMs: DAY }, // 365
} as const;
export function downsample(points: { tMs: number; v: number }[], bucketMs: number) {
  const m = new Map<number, number[]>();
  for (const p of points) { const k = Math.floor(p.tMs / bucketMs) * bucketMs; (m.get(k) ?? m.set(k, []).get(k)!).push(p.v); }
  return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([tMs, v]) => ({
    tMs, avg: v.reduce((s, x) => s + x, 0) / v.length, min: Math.min(...v), max: Math.max(...v), n: v.length,
  }));
}
/** Quiet hours may cross midnight. Safety alerts ignore quiet hours (Section 7.2). */
export function inQuietHours(minutesOfDay: number, startMin: number, endMin: number): boolean {
  if (startMin === endMin) return false;
  return startMin < endMin ? minutesOfDay >= startMin && minutesOfDay < endMin : minutesOfDay >= startMin || minutesOfDay < endMin;
}
export const shouldNotify = (severity: Severity, quiet: boolean, enabled: boolean) =>
  severity === 'safety' ? true : enabled && !quiet;
/** System Usability Scale: ten items scored 1..5; odd items (score-1), even items (5-score), sum * 2.5. */
export function susScore(items: number[]): number {
  if (items.length !== 10) throw new Error('SUS needs 10 items');
  return items.reduce((s, v, i) => s + (i % 2 === 0 ? v - 1 : 5 - v), 0) * 2.5;
}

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

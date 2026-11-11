/**
 * EZ Pool app formulas: units, report constants, and the display metrics the app and Cloud Functions compute
 * (supply estimate, time in range, percentiles, connection state, alert checks, quiet hours).
 * Source of every constant: Team 9 Report 2 (section and table noted inline).
 * Constants marked PROPOSED are NOT in the report; the team must confirm them.
 *
 * Dosing and sensor-calibration math is NOT here: the Arduino computes every dose and applies its own calibration.
 * The reference version of that math lives in src/data/mock/firmwareModel.ts, used only by the mock device and as
 * the spec the firmware is ported from. src/constraints.test.ts fails if app code imports it.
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

// ---------------------------------------------------------------- probe life
/** pH probe replacement reminder: 6 calendar months after install. Returns due date and life used (0..1+). */
export function phProbeLife(installedMs: number, nowMs: number) {
  const d = new Date(installedMs);
  const due = new Date(d); due.setMonth(due.getMonth() + SPEC.phProbeLifeMonths);
  return { dueMs: due.getTime(), used: (nowMs - installedMs) / (due.getTime() - installedMs) };
}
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

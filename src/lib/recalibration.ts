/**
 * When does a sensor need recalibrating (or replacing)? This is the one sensor decision the app makes: the Arduino
 * computes every dose and applies the calibration itself, from the owner's test result (docs/firmware-interface.md).
 *
 * Triggers (Team 9 Report 2):
 *  - Drift (Section 6.10, Table B-3): an owner test differs from the sensor by more than 0.5 ppm FC or 0.1 pH.
 *    The first miss asks for a retest; a second miss within 7 days means recalibrate (PROPOSED escalation).
 *    Tests from before the last calibration no longer count.
 *  - pH calibration age: the SEN0169-V2 datasheet recommends monthly calibration.
 *  - pH probe health: electrode slope under 85% of ideal after a two-buffer calibration (PROPOSED threshold).
 *  - pH probe age: replace after 6 months (Table B-3).
 * The chlorine sensor (SEN0712) is factory calibrated, so only drift applies to it.
 *
 * Pure functions with no dependencies beyond formulas.ts; Cloud Functions use a synced copy for alerts.
 */
import { DAY, driftDetected, phProbeLife } from './formulas';

export type SensorKind = 'fc' | 'ph';
export type RecalLevel = 'ok' | 'retest' | 'recalibrate' | 'replace';
export type RecalReason =
  | 'drift' | 'drift_repeated' | 'never_calibrated' | 'calibration_overdue' | 'slope_low' | 'probe_expired';

export const RECAL_RULES = {
  /** A second drift miss within this window escalates retest to recalibrate (Section 6.10, PROPOSED). */
  driftRepeatWindowMs: 7 * DAY,
  /** SEN0169-V2 datasheet: calibrate the pH probe monthly. */
  phCalibrationIntervalMs: 30 * DAY,
  /** Replace the pH probe below this slope, percent of ideal (Section 6.11, PROPOSED). */
  replaceBelowSlopePct: 85,
};

const RANK: Record<RecalLevel, number> = { ok: 0, retest: 1, recalibrate: 2, replace: 3 };
const LEVEL_OF: Record<RecalReason, RecalLevel> = {
  drift: 'retest', drift_repeated: 'recalibrate', never_calibrated: 'recalibrate', calibration_overdue: 'recalibrate',
  slope_low: 'replace', probe_expired: 'replace',
};

export interface TestPoint { ts: number; value: number; sensorValueAtTest: number | null }

/**
 * Drift from owner tests of one sensor, judged at the newest test. A newest test that agrees with the sensor clears
 * earlier misses.
 */
export function driftLevel(
  kind: SensorKind, tests: TestPoint[], lastCalibrationMs?: number,
): { level: 'ok' | 'retest' | 'recalibrate'; latest: TestPoint | null } {
  const usable = tests
    .filter(t => t.sensorValueAtTest != null && (lastCalibrationMs == null || t.ts > lastCalibrationMs))
    .sort((a, b) => b.ts - a.ts);
  const latest = usable[0] ?? null;
  const misses = (t: TestPoint) => driftDetected(kind, t.sensorValueAtTest!, t.value);
  if (!latest || !misses(latest)) return { level: 'ok', latest };
  const repeat = usable.slice(1).some(t => latest.ts - t.ts <= RECAL_RULES.driftRepeatWindowMs && misses(t));
  return { level: repeat ? 'recalibrate' : 'retest', latest };
}

export interface RecalInput {
  kind: SensorKind;
  nowMs: number;
  /** Owner tests of this kind, any order. */
  tests: TestPoint[];
  /** status.lastCalibrationFc / lastCalibrationPh. */
  lastCalibrationMs?: number;
  /** pH only: status.phSlopePct reported by the device. */
  phSlopePct?: number;
  /** pH only: probe.phInstalled. */
  phInstalledMs?: number;
}

export interface RecalCheck { level: RecalLevel; reasons: RecalReason[] }

export function recalibrationCheck(a: RecalInput): RecalCheck {
  const reasons: RecalReason[] = [];
  const drift = driftLevel(a.kind, a.tests, a.lastCalibrationMs).level;
  if (drift === 'retest') reasons.push('drift');
  if (drift === 'recalibrate') reasons.push('drift_repeated');
  if (a.kind === 'ph') {
    if (a.lastCalibrationMs == null) reasons.push('never_calibrated');
    else if (a.nowMs - a.lastCalibrationMs > RECAL_RULES.phCalibrationIntervalMs) reasons.push('calibration_overdue');
    if (a.phSlopePct != null && a.phSlopePct < RECAL_RULES.replaceBelowSlopePct) reasons.push('slope_low');
    if (a.phInstalledMs != null && phProbeLife(a.phInstalledMs, a.nowMs).used >= 1) reasons.push('probe_expired');
  }
  const level = reasons.reduce<RecalLevel>((l, r) => (RANK[LEVEL_OF[r]] > RANK[l] ? LEVEL_OF[r] : l), 'ok');
  return { level, reasons };
}

/** True when the owner should calibrate now (retest-only drift is not enough). */
export const needsRecalibration = (c: RecalCheck) => RANK[c.level] >= RANK.recalibrate;

const SENSOR: Record<SensorKind, string> = { fc: 'chlorine sensor', ph: 'pH probe' };
const REASON_TEXT: Record<RecalReason, (k: SensorKind) => string> = {
  drift: k => `Your last test disagreed with the ${SENSOR[k]}. Retest with a fresh sample.`,
  drift_repeated: k => `Your tests disagreed with the ${SENSOR[k]} twice this week. Calibrate it to your test.`,
  never_calibrated: () => 'The pH probe has not been calibrated yet.',
  calibration_overdue: () => 'The pH probe was last calibrated over a month ago. Calibrate it monthly.',
  slope_low: () => `The pH probe responds at under ${RECAL_RULES.replaceBelowSlopePct}% of ideal. Replace it.`,
  probe_expired: () => 'The pH probe has reached its 6 month life. Replace it.',
};
export const recalReasonText = (kind: SensorKind, r: RecalReason) => REASON_TEXT[r](kind);

/** Probe health from the slope the device reports after a two-buffer calibration. */
export function slopeHealth(slopePct: number): { ok: boolean; text: string } {
  const pct = Math.round(slopePct);
  return slopePct >= RECAL_RULES.replaceBelowSlopePct
    ? { ok: true, text: `Probe response is ${pct}% of ideal. The probe is healthy.` }
    : { ok: false, text: `Probe response is ${pct}% of ideal, below ${RECAL_RULES.replaceBelowSlopePct}%. Replace the probe.` };
}

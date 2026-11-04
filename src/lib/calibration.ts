/** pH calibration helpers for the Calibration screen (Build Plan Section 5.7). */
import { DAY } from './formulas';

/** PROPOSED (Section 5.7): accept a buffer when readings span under 5 mV over the last 10 s. */
export const STABLE_WINDOW_MS = 10_000;
export const STABLE_RANGE_MV = 5;
const MIN_SAMPLES = 4;
/** PROPOSED (Section 6.11): recommend a new probe below 85% slope efficiency. */
export const REPLACE_BELOW_EFFICIENCY = 0.85;
/** SEN0169-V2 datasheet recommends monthly calibration. */
export const CALIBRATION_INTERVAL_MS = 30 * DAY;

export function isStable(samples: { tMs: number; mv: number }[], nowMs: number): boolean {
  const recent = samples.filter(s => nowMs - s.tMs <= STABLE_WINDOW_MS);
  if (recent.length < MIN_SAMPLES) return false;
  const mv = recent.map(s => s.mv);
  return Math.max(...mv) - Math.min(...mv) < STABLE_RANGE_MV;
}

export function probeHealth(slopeEfficiency: number): { ok: boolean; text: string } {
  const pct = Math.round(slopeEfficiency * 100);
  return slopeEfficiency >= REPLACE_BELOW_EFFICIENCY
    ? { ok: true, text: `Probe response is ${pct}% of ideal. The probe is healthy.` }
    : { ok: false, text: `Probe response is ${pct}% of ideal, below 85%. Replace the probe.` };
}

export const calibrationDue = (lastMs: number | undefined, nowMs: number) =>
  lastMs == null || nowMs - lastMs > CALIBRATION_INTERVAL_MS;

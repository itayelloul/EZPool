/**
 * Alert rules engine (Build Plan Sections 4.5, 6.9, 6.10, 6.13). Pure functions, no Firebase imports, so the root
 * Jest suite tests them directly. These rules only observe and notify; nothing here can cause a dose
 * (constraint 2).
 *
 * Copy rule (Section 5.4): say what happened, what the device is doing, and what the owner should do.
 */
import {
  DAY, HOUR, MIN, SPEC, algaeWarning, galToL, inQuietHours, phProbeLife, sensorAt, shouldNotify, type Severity,
} from '../shared/formulas';
import { RECAL_RULES, driftLevel } from '../shared/recalibration';
import type { AlertKey, DeviceSettings, DeviceStatus, Dose, OwnerTest, Reading } from '../shared/types';

/** Thresholds the report does not give. PROPOSED: the team confirms each one. */
export const ALERT_RULES = {
  /** FC alert when more than this far from the owner's target (1 to 3 ppm at the default 2.0, the HOQ band). */
  fcAlertDeviationPpm: 1.0,
  /** pH outside this band is a safety alert; outside the owner's band (7.2 to 7.8) is a warning. */
  phSafetyBand: [7.0, 8.0] as const,
  /** Consecutive out-of-range readings before alerting: one noisy reading never alerts; two is 15 min later. */
  consecutiveReadings: 2,
  /** A gap this long between readings counts as a pump stop for the overnight algae check. */
  pumpStopGapMs: 2 * HOUR,
  /** Device offline after this long without a heartbeat (Section 6.8). */
  offlineAfterMs: 60 * MIN,
  /** One-off event alerts (algae, drift, blocked overdose) close themselves after this long. */
  eventAlertTtlMs: DAY,
  /** A second drift exceedance within this window escalates "retest" to "recalibrate" (Section 6.10). */
  driftEscalationWindowMs: RECAL_RULES.driftRepeatWindowMs,
  /** Early pH probe notice at 5 of 6 months (Section 6.12, PROPOSED). */
  probeEarlyNoticeUsed: 5 / 6,
};

export interface AlertDraft { key: AlertKey; severity: Severity; title: string; body: string }
export interface AlertActions { raise: AlertDraft[]; resolve: AlertKey[] }
const none = (): AlertActions => ({ raise: [], resolve: [] });

export const EVENT_ALERT_KEYS: AlertKey[] = [
  'algae_overnight_drop', 'sensor_drift_fc', 'sensor_drift_ph', 'fc_overdose_blocked',
];

// ---------------------------------------------------------------- readings (onReading)

const fcOut = (fc: number, target: number) => Math.abs(fc - target) > ALERT_RULES.fcAlertDeviationPpm;
const phOut = (ph: number, s: Pick<DeviceSettings, 'phTargetLow' | 'phTargetHigh'>) => ph < s.phTargetLow || ph > s.phTargetHigh;

/**
 * @param previous earlier readings, newest first (at least consecutiveReadings - 1 of them for range checks)
 * @param chlorineBetween chlorine doses done between previous[0] and this reading (algae check credit)
 */
export function evaluateReading(
  reading: Reading, previous: Reading[], settings: DeviceSettings, chlorineBetween: Dose[] = [],
): AlertActions {
  const out = none();
  const recent = [reading, ...previous].slice(0, ALERT_RULES.consecutiveReadings);
  const enough = recent.length === ALERT_RULES.consecutiveReadings;

  if (!fcOut(reading.fc, settings.fcTargetPpm)) out.resolve.push('fc_out_of_range');
  else if (enough && recent.every(r => fcOut(r.fc, settings.fcTargetPpm))) {
    const high = reading.fc > settings.fcTargetPpm;
    const severe = reading.fc >= SPEC.fcOverdoseLimitPpm;
    out.raise.push({
      key: 'fc_out_of_range', severity: severe ? 'safety' : 'warning',
      title: high ? 'Chlorine is high' : 'Chlorine is low',
      body: high
        ? `Chlorine is ${reading.fc.toFixed(1)} ppm and the target is ${settings.fcTargetPpm.toFixed(1)} ppm. The device has stopped adding chlorine.${severe ? ' Keep swimmers out until it falls below 10 ppm.' : ' It will come down on its own; no action is needed unless it keeps rising.'}`
        : `Chlorine is ${reading.fc.toFixed(1)} ppm and the target is ${settings.fcTargetPpm.toFixed(1)} ppm. The device is adding chlorine. If it stays low, check the chlorine tank and pump tubing.`,
    });
  }

  if (!phOut(reading.ph, settings)) out.resolve.push('ph_out_of_range');
  else if (enough && recent.every(r => phOut(r.ph, settings))) {
    const high = reading.ph > settings.phTargetHigh;
    const [lo, hi] = ALERT_RULES.phSafetyBand;
    out.raise.push({
      key: 'ph_out_of_range', severity: reading.ph < lo || reading.ph > hi ? 'safety' : 'warning',
      title: high ? 'pH is high' : 'pH is low',
      body: high
        ? `pH is ${reading.ph.toFixed(1)}, above ${settings.phTargetHigh.toFixed(1)}. The device will add acid at its next acid check. If it stays high for a day, check the acid jug.`
        : `pH is ${reading.ph.toFixed(1)}, below ${settings.phTargetLow.toFixed(1)}. The device has stopped adding acid. Test the water and add pH increaser if your test agrees.`,
    });
  }

  const prev = previous[0];
  if (prev && (reading.sampleTs - prev.sampleTs > ALERT_RULES.pumpStopGapMs || !prev.flowOk)) {
    // Credit chlorine added during the gap with the rise the device itself expected from each dose.
    const added = chlorineBetween.reduce((s, d) => s + (d.expectedFcRisePpm ?? 0), 0);
    if (algaeWarning(prev.fc, reading.fc, added)) {
      const drop = prev.fc + added - reading.fc;
      out.raise.push({
        key: 'algae_overnight_drop', severity: 'warning', title: 'Chlorine dropped overnight',
        body: `Chlorine dropped ${drop.toFixed(1)} ppm overnight. This can be an early sign of algae. The device will bring chlorine back up. Check the pool and brush the walls.`,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------- device status (onStatus, staleDeviceCheck)

/** Level-triggered: raise while a condition holds, resolve when it clears. The store makes raising idempotent. */
export function evaluateStatus(status: DeviceStatus): AlertActions {
  const out = none();
  out.resolve.push('device_offline'); // any status write is a heartbeat
  const level = (on: boolean, d: AlertDraft) => (on ? out.raise.push(d) : out.resolve.push(d.key));
  level(!status.flowOk, {
    key: 'flow_lost', severity: 'warning', title: 'No water flow',
    body: 'The sensor pod is not detecting water flow, so dosing is paused. If the pool pump should be running, check it and the sensor line.',
  });
  level(status.chlorineLow, {
    key: 'tank_low_chlorine', severity: 'warning', title: 'Chlorine tank is low',
    body: 'The chlorine tank reached its low mark. The device keeps dosing from the reserve for about 3 days. Refill it soon, then tap "I refilled" in Supply.',
  });
  level(status.acidLow, {
    key: 'tank_low_acid', severity: 'warning', title: 'Acid jug is low',
    body: 'The acid jug reached its low mark. The device keeps dosing from the reserve for about 3 days. Refill it soon, then tap "I refilled" in Supply.',
  });
  level(!status.fcSensorOk, {
    key: 'sensor_fault_fc', severity: 'warning', title: 'Chlorine sensor problem',
    body: 'The chlorine sensor reported a fault, so the device has stopped dosing chlorine. Check the sensor cable and that water is flowing through the pod.',
  });
  level(!status.phSensorOk, {
    key: 'sensor_fault_ph', severity: 'warning', title: 'pH probe problem',
    body: 'The pH probe reported a fault, so the device has stopped dosing acid. Check the probe cable, then calibrate the probe.',
  });
  return out;
}

export function evaluateStale(nowMs: number, lastSeenMs: number): AlertActions {
  if (nowMs - lastSeenMs <= ALERT_RULES.offlineAfterMs) return none();
  return {
    resolve: [],
    raise: [{
      key: 'device_offline', severity: 'warning', title: 'Device is offline',
      body: `We have not heard from the device for ${Math.round((nowMs - lastSeenMs) / HOUR) || 1} h. Dosing continues on the device. Check its power and Wi-Fi.`,
    }],
  };
}

/** Event alerts older than the TTL that should be closed. */
export function expiredEventAlerts(active: { key: AlertKey; ts: number }[], nowMs: number): AlertKey[] {
  return active.filter(a => EVENT_ALERT_KEYS.includes(a.key) && nowMs - a.ts > ALERT_RULES.eventAlertTtlMs).map(a => a.key);
}

// ---------------------------------------------------------------- owner tests (onTestCreate)

/**
 * Drift check (Section 6.10). The sensor value is re-derived from logged readings, not trusted from the app.
 * @param readings readings around the test time, ascending
 * @param earlierTests this owner's tests of the same kind in the escalation window, excluding this one
 * @param lastCalibrationMs the sensor's last calibration (status.lastCalibrationFc/Ph); earlier tests no longer count
 */
export function evaluateTest(
  test: Pick<OwnerTest, 'ts' | 'kind' | 'value'>, readings: Reading[], earlierTests: Pick<OwnerTest, 'ts' | 'value' | 'sensorValueAtTest'>[],
  lastCalibrationMs?: number,
): AlertActions & { sensor: number | null } {
  if (test.kind === 'temp') return { ...none(), sensor: null };
  const kind = test.kind;
  const key: AlertKey = kind === 'fc' ? 'sensor_drift_fc' : 'sensor_drift_ph';
  const sensor = sensorAt(readings.map(r => ({ tMs: r.sampleTs, v: kind === 'fc' ? r.fc : r.ph })), test.ts);
  if (sensor == null) return { ...none(), sensor };
  // Same rule the app uses to decide recalibration (src/lib/recalibration.ts).
  const level = driftLevel(kind, [{ ts: test.ts, value: test.value, sensorValueAtTest: sensor }, ...earlierTests], lastCalibrationMs).level;
  if (level === 'ok') return { raise: [], resolve: [key], sensor };
  const repeat = level === 'recalibrate';
  const name = kind === 'fc' ? 'chlorine sensor' : 'pH probe';
  const fmt = (v: number) => (kind === 'fc' ? `${v.toFixed(1)} ppm` : `pH ${v.toFixed(2)}`);
  return {
    sensor, resolve: [],
    raise: [{
      key, severity: 'warning',
      title: repeat ? `Recalibrate the ${name}` : `Possible ${name} drift`,
      body: repeat
        ? `Your tests disagreed with the ${name} twice this week (latest: test ${fmt(test.value)}, sensor ${fmt(sensor)}). The device keeps dosing from the sensor. Calibrate it from the Calibration screen.`
        : `Your test read ${fmt(test.value)} and the ${name} read ${fmt(sensor)}. The device keeps dosing from the sensor. Retest with a fresh sample; if it still differs, recalibrate.`,
    }],
  };
}

// ---------------------------------------------------------------- doses (onDoseCreate)

export function evaluateDose(dose: Pick<Dose, 'status' | 'reason' | 'fcBefore'>): AlertActions {
  if (dose.status !== 'skipped' || dose.reason !== 'skipped_would_exceed_fc_10') return none();
  return {
    resolve: [],
    raise: [{
      key: 'fc_overdose_blocked', severity: 'safety', title: 'Chlorine dose blocked',
      body: `The device blocked a chlorine dose that would have pushed chlorine above 10 ppm${dose.fcBefore != null ? ` (it was ${dose.fcBefore.toFixed(1)} ppm)` : ''}. Nothing was added. If this repeats, test the water and check the sensor.`,
    }],
  };
}

// ---------------------------------------------------------------- pH probe life (dailyRollup)

/** Reminder at 5 months (info) escalating to "replace now" at 6 months (warning). Resolves after a new probe. */
export function evaluateProbe(phInstalledMs: number, nowMs: number): AlertActions {
  if (!Number.isFinite(phInstalledMs)) return none();
  const { dueMs, used } = phProbeLife(phInstalledMs, nowMs);
  if (used < ALERT_RULES.probeEarlyNoticeUsed) return { raise: [], resolve: ['ph_probe_replace'] };
  const due = new Date(dueMs).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
  return {
    resolve: [],
    raise: [used >= 1
      ? {
        key: 'ph_probe_replace', severity: 'warning', title: 'Replace the pH probe',
        body: 'The pH probe has reached its 6 month life, so its readings may drift. The device keeps dosing. Replace the probe, then calibrate it and record the new install date in Calibration.',
      }
      : {
        key: 'ph_probe_replace', severity: 'info', title: 'pH probe due for replacement soon',
        body: `The pH probe reaches its 6 month life on ${due}. Order a replacement so you have it ready.`,
      }],
  };
}

// ---------------------------------------------------------------- tank low switch (onStatus)

/**
 * Section 6.7 self-correction: when a low switch trips, the tank is at its reserve, so set the pumped volume to
 * (capacity - reserve) and the estimate matches reality. Returns null when no correction is needed.
 */
export function lowSwitchCorrectionMl(
  chem: 'chlorine' | 'acid', wasLow: boolean, isLow: boolean, capacityGal?: number,
): number | null {
  if (wasLow || !isLow) return null;
  const cap = chem === 'chlorine' ? capacityGal ?? SPEC.chlorineTankGal : SPEC.acidTankGal;
  const reserve = chem === 'chlorine' ? SPEC.chlorineReserveGal : SPEC.acidReserveGal;
  return galToL(cap - reserve) * 1000;
}

// ---------------------------------------------------------------- notification plan (sendAlert)

export interface NotifyPrefs {
  notifyPush: boolean; notifyEmail: boolean; quietStartMin: number; quietEndMin: number; tz: string;
  hasPushTokens: boolean; hasEmail: boolean;
}

/** Minutes after midnight in an IANA time zone. Falls back to UTC for an unknown zone. */
export function minuteOfDayInTz(nowMs: number, tz: string): number {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
      .formatToParts(nowMs);
  } catch {
    const d = new Date(nowMs);
    return d.getUTCHours() * 60 + d.getUTCMinutes();
  }
  const get = (t: string) => Number(parts.find(p => p.type === t)?.value ?? 0);
  return get('hour') * 60 + get('minute');
}

/**
 * Who gets told, and how (Section 6.13). Safety alerts always send, on every channel the owner has, ignoring
 * quiet hours and toggles. Others respect toggles and quiet hours; held ones go out in one summary later.
 */
export function notifyPlan(severity: Severity, p: NotifyPrefs, nowMs: number) {
  const quiet = inQuietHours(minuteOfDayInTz(nowMs, p.tz), p.quietStartMin, p.quietEndMin);
  const push = p.hasPushTokens && shouldNotify(severity, quiet, p.notifyPush);
  const email = p.hasEmail && shouldNotify(severity, quiet, p.notifyEmail);
  const held = severity !== 'safety' && quiet && ((p.notifyPush && p.hasPushTokens) || (p.notifyEmail && p.hasEmail));
  return { push, email, held, quiet };
}

/** One push summarising alerts held during quiet hours (PROPOSED, Section 6.13). */
export function quietSummary(titles: string[]): { title: string; body: string } | null {
  if (!titles.length) return null;
  return titles.length === 1
    ? { title: titles[0], body: 'This alert came in during quiet hours. Open EZ Pool for details.' }
    : { title: `${titles.length} pool alerts during quiet hours`, body: `${titles.slice(0, 3).join(', ')}${titles.length > 3 ? ', and more' : ''}. Open EZ Pool for details.` };
}

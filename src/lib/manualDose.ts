/**
 * Manual dose preview (Section 6.15). Only pre-disables the button and explains why; the controller re-checks every
 * rule and is the only authority.
 */
import {
  DAY, MIN, SPEC, defaultPumpGpm, fcRiseFromMl, manualChlorineGate, mixingTimeMin, pendingPpm, type DoseGate,
} from './formulas';
import type { Chem, DeviceSettings, Dose } from '../data/types';

/** The Bluetooth firmware's limits for MDOSE (ez_pool_final.ino: MIN_DOSE_ML, MAX_DOSE_ML, MIX_WAIT_MS, pump rate). */
export const BLE_DOSE = { minMl: 0.5, maxMl: 250, mixWaitMs: 60_000, pumpMlPerMin: 200, maxFcPpm: SPEC.fcOverdoseLimitPpm };

/**
 * Manual dose preview for the Bluetooth controller. Mirrors the MDOSE checks the app can see; the firmware also refuses
 * acid that would take pH below the target range, using its own acid model, so that one is left to it.
 */
export function previewBleManualDose(a: {
  chem: Chem; ml: number; settings: DeviceSettings; settingsOnDevice: boolean; fc: number | null; ph: number | null;
  doses: Dose[]; nowMs: number; nearby: boolean;
}): DoseGate & { deltaPpm: number | null } {
  const reasons: string[] = [];
  if (!a.nearby) reasons.push('not_connected');
  if (!a.settingsOnDevice) reasons.push('no_settings');
  if (a.settings.pausedDosing) reasons.push('paused');
  if (a.ml < BLE_DOSE.minMl || a.ml > BLE_DOSE.maxMl) reasons.push('ml_range');
  // Any pump run (automatic, manual or prime) starts the mixing wait when it ends.
  const runEnd = (d: Dose) => d.ts + (d.ml / BLE_DOSE.pumpMlPerMin) * MIN;
  if (a.doses.some(d => d.status === 'done' && a.nowMs - runEnd(d) < BLE_DOSE.mixWaitMs)) reasons.push('mixing');
  let deltaPpm: number | null = null;
  if (a.chem === 'chlorine') {
    deltaPpm = fcRiseFromMl(a.ml, a.settings.poolGal, a.settings.clPct ?? SPEC.chlorineStrengthFreshPct);
    if (a.fc == null) reasons.push('cl_sensor');
    else if (a.fc + deltaPpm > BLE_DOSE.maxFcPpm) reasons.push('cl_too_high');
  } else if (a.ph == null) {
    reasons.push('ph_sensor');
  }
  return { allowed: reasons.length === 0, reasons, deltaPpm };
}

export function previewManualDose(a: {
  chem: Chem; ml: number; settings: DeviceSettings; fc: number | null; doses: Dose[]; nowMs: number;
  nearby: boolean; flowOk: boolean;
}): DoseGate & { deltaPpm: number | null; pendingPpm: number } {
  const done = a.doses.filter(d => d.status === 'done' && a.nowMs - d.ts < DAY);
  const strength = SPEC.chlorineStrengthFreshPct; // fresh strength overstates the rise, the cautious direction
  const T = mixingTimeMin(a.settings.poolGal, a.settings.pumpGpm ?? defaultPumpGpm(a.settings.poolGal));
  const pending = pendingPpm(done.filter(d => d.chem === 'chlorine')
    .map(d => ({ tMs: d.ts, deltaPpm: fcRiseFromMl(d.ml, a.settings.poolGal, strength) })), a.nowMs, T);
  const last = (chem: Chem) => done.filter(d => d.chem === chem).reduce<number | null>((m, d) => (m == null || d.ts > m ? d.ts : m), null);

  if (a.chem === 'chlorine') {
    const deltaPpm = fcRiseFromMl(a.ml, a.settings.poolGal, strength);
    const todayMl = done.filter(d => d.chem === 'chlorine' && new Date(d.ts).toDateString() === new Date(a.nowMs).toDateString())
      .reduce((s, d) => s + d.ml, 0);
    const gate = manualChlorineGate({
      fc: a.fc ?? 0, pendingPpm: pending, deltaPpm, flowOk: a.flowOk, lastAcidMs: last('acid'), nowMs: a.nowMs,
      nearby: a.nearby, paused: a.settings.pausedDosing, dailyCapMl: a.settings.dailyChlorineLimitMl,
      todayMl, volMl: a.ml,
    });
    if (a.fc == null) gate.reasons.push('no_reading');
    return { ...gate, allowed: gate.reasons.length === 0, deltaPpm, pendingPpm: pending };
  }
  const reasons: string[] = [];
  if (!a.nearby) reasons.push('not_connected');
  if (!a.flowOk) reasons.push('no_flow');
  if (a.settings.pausedDosing) reasons.push('paused');
  const lastCl = last('chlorine');
  if (lastCl != null && a.nowMs - lastCl < SPEC.dosingSeparationMin * MIN) reasons.push('within_30_min_of_chlorine');
  return { allowed: reasons.length === 0, reasons, deltaPpm: null, pendingPpm: pending };
}

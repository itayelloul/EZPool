/**
 * Manual dose preview (Section 6.15). Only pre-disables the button and explains why; the controller re-checks every
 * rule and is the only authority.
 */
import {
  DAY, MIN, SPEC, defaultPumpGpm, fcRiseFromMl, manualChlorineGate, mixingTimeMin, pendingPpm, type DoseGate,
} from './formulas';
import type { Chem, DeviceSettings, Dose } from '../data/types';

export function previewManualDose(a: {
  chem: Chem; ml: number; settings: DeviceSettings; fc: number | null; doses: Dose[]; nowMs: number;
  onHomeNetwork: boolean; flowOk: boolean;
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
      onHomeNetwork: a.onHomeNetwork, paused: a.settings.pausedDosing, dailyCapMl: a.settings.dailyChlorineLimitMl,
      todayMl, volMl: a.ml,
    });
    if (a.fc == null) gate.reasons.push('no_reading');
    return { ...gate, allowed: gate.reasons.length === 0, deltaPpm, pendingPpm: pending };
  }
  const reasons: string[] = [];
  if (!a.onHomeNetwork) reasons.push('not_on_home_network');
  if (!a.flowOk) reasons.push('no_flow');
  if (a.settings.pausedDosing) reasons.push('paused');
  const lastCl = last('chlorine');
  if (lastCl != null && a.nowMs - lastCl < SPEC.dosingSeparationMin * MIN) reasons.push('within_30_min_of_chlorine');
  return { allowed: reasons.length === 0, reasons, deltaPpm: null, pendingPpm: pending };
}

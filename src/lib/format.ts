/**
 * Display formatting and dose-log copy (Build Plan constraint 9 and Section 5.3).
 * FC to 0.1 ppm, pH to 0.1 in reasoning text (sensor is +/-0.1), temperature to 1 F, volumes to 1 mL / 0.1 fl oz.
 */
import { mlToFlOz } from './formulas';
import type { Dose, ReasonCode } from '../data/types';

export const fmtFc = (ppm: number) => `${ppm.toFixed(1)} ppm`;
export const fmtPh = (ph: number, digits: 1 | 2 = 1) => ph.toFixed(digits);
export const fmtTempF = (f: number) => `${Math.round(f)} °F`;
export const fmtMl = (ml: number) => `${Math.round(ml)} mL`;
export const fmtFlOz = (ml: number) => `${mlToFlOz(ml).toFixed(1)} fl oz`;

const chemName = (d: Dose) => (d.chem === 'chlorine' ? 'chlorine' : 'acid');
const fcWas = (d: Dose) => (d.fcBefore != null ? `Chlorine was ${fmtFc(d.fcBefore)}` : 'Chlorine was low');
const phWas = (d: Dose) => (d.phBefore != null ? `pH was ${fmtPh(d.phBefore)}` : 'pH was high');
const minsAgo = (d: Dose) => (d.gapMin != null ? `${Math.round(d.gapMin)} minutes ago` : 'less than 30 minutes ago');
const otherChem = (d: Dose) => (d.chem === 'chlorine' ? 'Acid' : 'Chlorine');

/** One-sentence explanation for a dose log row. The device's reason code is the source of truth. */
export function doseReasonText(d: Dose, fcTargetPpm: number): string {
  const added = `Added ${fmtMl(d.ml)} of ${chemName(d)}.`;
  const skipped = `Skipped ${chemName(d)}.`;
  const templates: Record<ReasonCode, () => string> = {
    below_target: () => `${added} ${fcWas(d)} and the target is ${fmtFc(fcTargetPpm)}.`,
    below_target_pending_considered: () =>
      `${added} ${fcWas(d)} with ${fmtFc(d.pendingPpm ?? 0)} still mixing, and the target is ${fmtFc(fcTargetPpm)}.`,
    preemptive_rain: () => `${added} Rain is forecast, so the device added a little chlorine ahead of it.`,
    preemptive_heat: () => `${added} Hot weather is forecast, so the device added a little chlorine ahead of it.`,
    preemptive_uv: () => `${added} Strong sun is forecast, so the device added a little chlorine ahead of it.`,
    ph_high_correction: () => `${added} ${phWas(d)}, above the target range.`,
    manual_owner: () => `${added} You started this dose from the app.`,
    skipped_no_flow: () => `${skipped} No water flow was detected, so dosing waited for the pump.`,
    skipped_30min_gap: () =>
      `${skipped} ${otherChem(d)} was dosed ${minsAgo(d)}, and the two chemicals must be 30 minutes apart.`,
    skipped_would_exceed_fc_10: () => `${skipped} The dose would have pushed chlorine above the 10 ppm safety limit.`,
    skipped_ph_out_of_band: () => `${skipped} The dose would have moved pH outside 7.2 to 7.8.`,
    skipped_daily_limit: () => `${skipped} Today's chlorine limit has been reached.`,
    skipped_paused: () => `${skipped} Dosing is paused.`,
    skipped_pending_dose_covers: () =>
      `${skipped} ${fmtFc(d.pendingPpm ?? 0)} of chlorine from an earlier dose is still mixing and will cover the gap.`,
    skipped_sensor_fault: () => `${skipped} A sensor reported a fault, so the device did not trust the reading.`,
    skipped_tank_empty: () => `${skipped} The ${chemName(d)} tank is empty.`,
    manual_prime: () => `Pumped ${fmtMl(d.ml)} of ${chemName(d)}. You ran the pump from the app to fill its tube.`,
  };
  return templates[d.reason]();
}

/** Input checks for Add Test (Section 5.6) and Setup (Section 5.8). Errors block saving; warnings do not. */
import { SPEC } from './formulas';
import type { DeviceSettings, TestKind } from '../data/types';

export const TEST_RANGE: Record<TestKind, [number, number]> = { fc: [0, 10], ph: [6.5, 8.5], temp: [32, 100] };
const TEST_LABEL: Record<TestKind, string> = { fc: 'Chlorine', ph: 'pH', temp: 'Temperature' };

/** Parses a typed number; accepts a comma decimal separator. */
export function parseNumber(text: string): number | null {
  const t = text.trim().replace(',', '.');
  if (!/^-?\d*\.?\d+$/.test(t)) return null;
  return Number(t);
}

export function validateTest(kind: TestKind, text: string): { value: number | null; error: string | null } {
  const value = parseNumber(text);
  if (value == null) return { value: null, error: 'Enter a number.' };
  const [lo, hi] = TEST_RANGE[kind];
  if (value < lo || value > hi) return { value: null, error: `${TEST_LABEL[kind]} must be between ${lo} and ${hi}.` };
  return { value, error: null };
}

export interface SettingsCheck { errors: Partial<Record<keyof DeviceSettings, string>>; warnings: Partial<Record<keyof DeviceSettings, string>> }

export function validateSettings(s: Partial<DeviceSettings>): SettingsCheck {
  const errors: SettingsCheck['errors'] = {};
  const warnings: SettingsCheck['warnings'] = {};
  if (s.poolGal != null) {
    if (!(s.poolGal > 0) || s.poolGal > 100_000) errors.poolGal = 'Enter the pool volume in gallons.';
    else if (s.poolGal < SPEC.poolGalRange[0] || s.poolGal > SPEC.poolGalRange[1]) {
      warnings.poolGal = `EZ Pool is designed for ${SPEC.poolGalRange[0].toLocaleString()} to ${SPEC.poolGalRange[1].toLocaleString()} gallons.`;
    }
  }
  if (s.fcTargetPpm != null) {
    const [lo, hi] = SPEC.fcDefaultTargetPpm;
    if (s.fcTargetPpm < lo || s.fcTargetPpm > hi) errors.fcTargetPpm = `Chlorine target must be ${lo} to ${hi} ppm.`;
  }
  if (s.phTargetLow != null && s.phTargetHigh != null) {
    if (s.phTargetLow >= s.phTargetHigh) errors.phTargetLow = 'The low end must be below the high end.';
    else if (s.phTargetLow < SPEC.phTarget[0] || s.phTargetHigh > SPEC.phTarget[1]) {
      errors.phTargetLow = `pH band must stay inside ${SPEC.phTarget[0]} to ${SPEC.phTarget[1]}, the device's safety band.`;
    }
  }
  if (s.dailyChlorineLimitMl != null && !(s.dailyChlorineLimitMl > 0 && s.dailyChlorineLimitMl <= 20_000)) {
    errors.dailyChlorineLimitMl = 'Enter a daily limit between 1 and 20,000 mL.';
  }
  if (s.pumpGpm != null && !(s.pumpGpm > 0 && s.pumpGpm <= 200)) errors.pumpGpm = 'Enter the pump flow in gallons per minute (1 to 200).';
  if (s.capacityGal != null && !(s.capacityGal >= 1 && s.capacityGal <= 55)) errors.capacityGal = 'Enter the chlorine tank size (1 to 55 gal).';
  // Same limits as checkSettings() in the Bluetooth firmware, so it never refuses what this form allows.
  if (s.clPct != null && !(s.clPct >= 0.5 && s.clPct <= 20)) errors.clPct = 'Enter the chlorine strength from the label (0.5 to 20%).';
  if (s.acidPct != null && !(s.acidPct >= 0.5 && s.acidPct <= 40)) errors.acidPct = 'Enter the acid strength from the label (0.5 to 40%).';
  return { errors, warnings };
}

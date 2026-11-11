/**
 * Firestore data model (Build Plan Section 4.1, updated for device-side dosing: docs/firmware-interface.md).
 * Split of work: the owner's pool specs go down in `settings`; the Arduino computes every dose and its own
 * calibration and reports the results up in `status`, `readings` and `doses`. The app only displays them and
 * decides when recalibration is needed (src/lib/recalibration.ts). Times are UTC milliseconds in app code; the Firestore layer
 * converts Timestamp <-> ms at the boundary so screens and lib/ never see SDK types.
 * No type here has a location field (constraint 3).
 */
import type { Severity } from '../lib/formulas';

export type Chem = 'chlorine' | 'acid';

export const REASON_CODES = [
  'below_target', 'below_target_pending_considered', 'preemptive_rain', 'preemptive_heat', 'preemptive_uv',
  'ph_high_correction', 'manual_owner', 'skipped_no_flow', 'skipped_30min_gap', 'skipped_would_exceed_fc_10',
  'skipped_ph_out_of_band', 'skipped_daily_limit', 'skipped_paused', 'skipped_pending_dose_covers',
  'skipped_sensor_fault', 'skipped_tank_empty',
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

export const ALERT_KEYS = [
  'tank_low_chlorine', 'tank_low_acid', 'fc_out_of_range', 'ph_out_of_range', 'flow_lost', 'algae_overnight_drop',
  'sensor_drift_fc', 'sensor_drift_ph', 'ph_probe_replace', 'device_offline', 'dose_no_response',
  'fc_overdose_blocked', 'sensor_fault_fc', 'sensor_fault_ph',
] as const;
export type AlertKey = (typeof ALERT_KEYS)[number];

export interface UserProfile {
  email: string;
  displayName?: string;
  createdAt: number;
  fcmTokens: string[];
  notifyPush: boolean;
  notifyEmail: boolean;
  /** Minutes after local midnight. */
  quietStartMin: number;
  quietEndMin: number;
  /** IANA time zone, e.g. America/New_York. */
  tz: string;
}

export type Surface = 'plaster' | 'vinyl' | 'fiberglass' | 'pebble' | 'other';

export interface DeviceSettings {
  poolGal: number;
  surface: Surface;
  fcTargetPpm: number;
  phTargetLow: number;
  phTargetHigh: number;
  dailyChlorineLimitMl: number;
  pausedDosing: boolean;
  /** Pool pump flow for the mixing estimate; device falls back to defaultPumpGpm() when absent. */
  pumpGpm?: number;
  /** Chlorine bin size (BOM 15 gal vs spec 12.5 gal, open question 10). */
  capacityGal?: number;
  updatedAt: number;
  /** Bumped by every owner save. The device echoes it in status.settingsRevApplied once stored in EEPROM. */
  rev?: number;
}

export type DosingState = 'running' | 'paused' | 'blocked';

export interface DeviceStatus {
  lastSeen: number;
  flowOk: boolean;
  rssi: number;
  lanIp: string;
  dosingState: DosingState;
  chlorineLow: boolean;
  acidLow: boolean;
  fcSensorOk: boolean;
  phSensorOk: boolean;
  binTempF?: number;
  lastCalibrationPh?: number;
  lastCalibrationFc?: number;
  /** Device-written explanation of a forecast-based adjustment (Section 6.16). The app only renders it. */
  forecastNote?: string;
  /** settings.rev the device last stored in EEPROM. Equal to settings.rev means the owner's specs are applied. */
  settingsRevApplied?: number;
  /** Device's estimate of the chlorine bin strength, percent (Section 6.6). Display only. */
  binStrengthPct?: number;
  /** pH electrode slope from the last two-buffer calibration, percent of the Nernst slope (Section 6.11). */
  phSlopePct?: number;
}

export interface TankSupply {
  lastRefill: number;
  pumpedSinceRefillMl: number;
}

export interface Device {
  id: string;
  ownerUid: string;
  name: string;
  fwVersion: string;
  createdAt: number;
  settings: DeviceSettings;
  status: DeviceStatus;
  supply: { chlorine: TankSupply; acid: TankSupply };
  probe: { phInstalled: number; fcInstalled?: number };
}

export interface Reading {
  id: string;
  sampleTs: number;
  fc: number;
  ph: number;
  tempF: number;
  flowOk: boolean;
  receivedTs?: number;
  fcRaw?: number;
  phV?: number;
}

export type DoseStatus = 'done' | 'skipped';

export interface Dose {
  id: string;
  ts: number;
  chem: Chem;
  ml: number;
  status: DoseStatus;
  reason: ReasonCode;
  fcBefore?: number;
  phBefore?: number;
  fcAfter?: number;
  phAfter?: number;
  forecastNote?: string;
  /** Minutes since the other chemical, for skipped_30min_gap copy. */
  gapMin?: number;
  /** Chlorine still mixing when the dose was decided, ppm (Section 6.4). */
  pendingPpm?: number;
  /** Free chlorine rise the device expects from this dose once mixed, ppm. Chlorine doses only. */
  expectedFcRisePpm?: number;
  manual: boolean;
}

export type TestKind = 'fc' | 'ph' | 'temp';
export type TestMethod = 'strip' | 'dpd' | 'photometer' | 'other';

export interface OwnerTest {
  id: string;
  ts: number;
  kind: TestKind;
  value: number;
  method: TestMethod;
  photoUrl?: string;
  sensorValueAtTest: number | null;
  delta: number | null;
  calibrated: boolean;
}

export interface Alert {
  id: string;
  ts: number;
  key: AlertKey;
  severity: Severity;
  title: string;
  body: string;
  resolvedTs?: number;
  seen: boolean;
}

export interface DailyRollup {
  /** yyyymmdd in the owner's time zone. */
  date: string;
  fcAvg: number; fcMin: number; fcMax: number;
  phAvg: number; phMin: number; phMax: number;
  tempAvg: number;
  nReadings: number;
  nInRange: number;
  clMl: number;
  acidMl: number;
  nDoses: number;
}

/**
 * The app's only path to data. Implemented by the mock store (Phase 1) and by Firestore (Phase 5).
 * There is deliberately no dose or calibration command here: those go only straight to the controller while the phone
 * is connected to it over Bluetooth (src/net/local.ts). See Build Plan constraint 1.
 */
import type {
  Alert, Chem, DailyRollup, Device, DeviceSettings, Dose, OwnerTest, Reading, UserProfile,
} from './types';

export type Unsubscribe = () => void;

/** Mirrors Firestore SnapshotMetadata. fromCache: served from the on-device snapshot, not confirmed live.
 *  hasPendingWrites: an owner write (settings, refill, test) is queued and not yet synced. */
export interface SnapshotMeta { fromCache: boolean; hasPendingWrites: boolean }
export type Listener<T> = (value: T, meta: SnapshotMeta) => void;
export const LIVE: SnapshotMeta = { fromCache: false, hasPendingWrites: false };
/** A listener that failed (e.g. permission denied). The last good value stays on screen. */
export type ErrorListener = (error: Error) => void;
export type DoseFilter = 'all' | 'chlorine' | 'acid' | 'skipped';

export interface DataSource {
  watchDevice(deviceId: string, cb: Listener<Device | null>, onError?: ErrorListener): Unsubscribe;
  watchLatestReading(deviceId: string, cb: Listener<Reading | null>, onError?: ErrorListener): Unsubscribe;
  /** Readings with sampleTs >= fromMs, ascending. */
  watchReadings(deviceId: string, fromMs: number, cb: Listener<Reading[]>, onError?: ErrorListener): Unsubscribe;
  /** Newest first. */
  watchDoses(deviceId: string, q: { limit: number; filter: DoseFilter }, cb: Listener<Dose[]>, onError?: ErrorListener): Unsubscribe;
  /** Newest first; includes resolved alerts (the History tab). */
  watchAlerts(deviceId: string, cb: Listener<Alert[]>, onError?: ErrorListener): Unsubscribe;
  watchTests(deviceId: string, fromMs: number, cb: Listener<OwnerTest[]>, onError?: ErrorListener): Unsubscribe;
  /** Rollups with date >= fromDate (yyyymmdd), ascending. */
  watchRollups(deviceId: string, fromDate: string, cb: Listener<DailyRollup[]>, onError?: ErrorListener): Unsubscribe;
  watchUser(uid: string, cb: Listener<UserProfile | null>, onError?: ErrorListener): Unsubscribe;

  updateSettings(deviceId: string, patch: Partial<DeviceSettings>): Promise<void>;
  markRefilled(deviceId: string, chem: Chem): Promise<void>;
  addTest(deviceId: string, test: Omit<OwnerTest, 'id'>): Promise<void>;
  markAlertSeen(deviceId: string, alertId: string): Promise<void>;
  updateUser(uid: string, patch: Partial<UserProfile>): Promise<void>;
  /** Owner records a new probe install date (Section 6.12). */
  updateProbe(deviceId: string, patch: Partial<Device['probe']>): Promise<void>;
}

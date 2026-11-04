/**
 * In-memory DataSource backed by the simulator. Listeners fire on every change, like Firestore snapshots,
 * and a timer keeps the simulation running every 15 minutes of wall time so live screens update.
 * setOnline(false) behaves like Firestore offline: no device data arrives, owner writes apply locally and are
 * flagged hasPendingWrites, and everything syncs when it comes back online.
 */
import { SPEC, MIN } from '../../lib/formulas';
import type { DataSource, DoseFilter, SnapshotMeta, Unsubscribe } from '../source';
import type { Chem, Dose, OwnerTest, Reading } from '../types';
import { computeRollups } from '../../lib/rollups';
import { MockDb, generateMockDb } from './generate';

const STEP = SPEC.sampleIntervalMin * MIN;

/** opts.empty: a newly paired device with no history yet (empty-state testing and demos). */
export function createMockSource(deviceId: string, opts: { nowMs?: number; tick?: boolean; empty?: boolean } = {}): DataSource & {
  db: MockDb; advanceTo(tMs: number): void; setOnline(online: boolean): void; dispose(): void;
  /** Changes the mock device makes itself (manual doses it accepted, calibration results). */
  deviceUpdate(apply: (db: MockDb) => void): void;
} {
  const db = generateMockDb(deviceId, opts.nowMs ?? Date.now());
  if (opts.empty) {
    db.readings = []; db.doses = []; db.alerts = []; db.tests = [];
    db.device.supply.chlorine = { lastRefill: db.simTs, pumpedSinceRefillMl: 0 };
    db.device.supply.acid = { lastRefill: db.simTs, pumpedSinceRefillMl: 0 };
    db.device.status.lastCalibrationPh = undefined;
    db.device.probe.phInstalled = db.simTs;
  }
  const listeners = new Set<() => void>();
  let online = true;
  let pendingWrites = 0;
  const meta = (): SnapshotMeta => ({ fromCache: !online, hasPendingWrites: pendingWrites > 0 });
  const emit = () => listeners.forEach(l => l());
  const write = (apply: () => void) => { apply(); if (!online) pendingWrites++; emit(); };
  const watch = <T>(compute: () => T, cb: (v: T, m: SnapshotMeta) => void): Unsubscribe => {
    const run = () => cb(compute(), meta());
    listeners.add(run);
    // Deliver the first snapshot asynchronously, as Firestore does.
    const t = setTimeout(run, 0);
    return () => { clearTimeout(t); listeners.delete(run); };
  };
  const own = (id: string) => id === deviceId;

  function advanceTo(tMs: number) {
    if (!online) return; // the device keeps dosing, but nothing reaches the app
    let changed = false;
    for (let t = db.simTs + STEP; t <= tMs; t += STEP) {
      const out = db.sim.step(t, db.device.settings);
      if (out.reading) db.readings.push(out.reading);
      db.doses.push(...out.doses);
      for (const u of out.doseUpdates) {
        const i = db.doses.findIndex(d => d.id === u.id);
        if (i >= 0) db.doses[i] = u;
      }
      db.alerts.push(...out.alerts);
      for (const d of out.doses) {
        if (d.status === 'done') db.device.supply[d.chem].pumpedSinceRefillMl += d.ml;
      }
      db.device.status = {
        ...db.device.status, lastSeen: t, flowOk: db.sim.pumpOn(t),
        dosingState: db.device.settings.pausedDosing ? 'paused' : 'running',
      };
      db.simTs = t;
      changed = true;
    }
    if (changed) emit();
  }

  const timer = opts.tick === false ? null : setInterval(() => advanceTo(Date.now()), 15_000);

  const doseMatches = (d: Dose, f: DoseFilter) =>
    f === 'all' || (f === 'skipped' ? d.status === 'skipped' : d.chem === f);

  return {
    db,
    advanceTo,
    deviceUpdate(apply) { apply(db); emit(); },
    setOnline(next: boolean) {
      if (next === online) return;
      online = next;
      if (online) { pendingWrites = 0; advanceTo(Date.now()); }
      emit();
    },
    dispose: () => { if (timer) clearInterval(timer); listeners.clear(); },

    watchDevice: (id, cb) => watch(() => (own(id) ? (JSON.parse(JSON.stringify(db.device)) as typeof db.device) : null), cb),
    watchLatestReading: (id, cb) =>
      watch((): Reading | null => (own(id) ? db.readings[db.readings.length - 1] ?? null : null), cb),
    watchReadings: (id, fromMs, cb) =>
      watch(() => (own(id) ? db.readings.filter(r => r.sampleTs >= fromMs) : []), cb),
    watchDoses: (id, q, cb) =>
      watch(() => (own(id) ? db.doses.filter(d => doseMatches(d, q.filter)).slice(-q.limit).reverse() : []), cb),
    watchAlerts: (id, cb) => watch(() => (own(id) ? [...db.alerts].sort((a, b) => b.ts - a.ts) : []), cb),
    watchTests: (id, fromMs, cb) => watch(() => (own(id) ? db.tests.filter(t => t.ts >= fromMs) : []), cb),
    watchRollups: (id, fromDate, cb) =>
      watch(() => (own(id)
        ? computeRollups(db.readings, db.doses, db.device.settings.fcTargetPpm, db.user.tz).filter(r => r.date >= fromDate)
        : []), cb),
    watchUser: (_uid, cb) => watch(() => ({ ...db.user }), cb),

    async updateSettings(id, patch) {
      if (!own(id)) return;
      write(() => {
        db.device.settings = { ...db.device.settings, ...patch, updatedAt: Date.now() };
        db.device.status.dosingState = db.device.settings.pausedDosing ? 'paused' : 'running';
      });
    },
    async markRefilled(id, chem: Chem) {
      if (!own(id)) return;
      write(() => {
        db.device.supply[chem] = { lastRefill: Date.now(), pumpedSinceRefillMl: 0 };
        db.device.status[chem === 'chlorine' ? 'chlorineLow' : 'acidLow'] = false;
      });
    },
    async addTest(id, test: Omit<OwnerTest, 'id'>) {
      if (!own(id)) return;
      write(() => { db.tests.push({ ...test, id: `test-${test.ts}` }); });
    },
    async markAlertSeen(id, alertId) {
      if (!own(id)) return;
      write(() => { db.alerts = db.alerts.map(a => (a.id === alertId ? { ...a, seen: true } : a)); });
    },
    async updateProbe(id, patch) {
      if (!own(id)) return;
      write(() => { db.device.probe = { ...db.device.probe, ...patch }; });
    },
    async updateUser(_uid, patch) {
      write(() => { db.user = { ...db.user, ...patch }; });
    },
  };
}

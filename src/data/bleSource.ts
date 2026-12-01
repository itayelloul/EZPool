/**
 * DataSource over the Bluetooth controller (EXPO_PUBLIC_DATA_SOURCE=ble). The firmware's lines, kept on the phone by
 * FirmwareStore, become the same Device / Reading / Dose / Alert shapes the screens already use. Owner writes that the
 * firmware understands (pool size, strengths, targets, pause) are sent over Bluetooth and must be confirmed by it; the
 * rest stay on the phone. Still no dose or calibration method here (constraint 1): those go through
 * src/net/bleLocal.ts, which only works while the phone is connected over Bluetooth.
 */
import { computeRollups } from '../lib/rollups';
import { fcBand } from '../lib/display';
import type { BleController } from '../net/bleController';
import { LinkDown, NoReply } from '../net/firmwareClient';
import type { FwAlertName, FwChem, FwSettings } from '../net/firmwareProtocol';
import type { AlertRec, DoseRec, StoreState } from '../net/firmwareStore';
import type { DataSource, DoseFilter, SnapshotMeta, Unsubscribe } from './source';
import type { Alert, AlertKey, Chem, Device, DeviceSettings, Dose, Reading } from './types';
import type { Severity } from '../lib/formulas';

export const BLE_DEVICE_ID = 'ble-controller';
export const BLE_UID = 'local-owner';

const chemOf = (c: FwChem): Chem => (c === 'CL' ? 'chlorine' : 'acid');
const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;

/** The firmware holds a chlorine band; the app holds a target with a ±0.5 ppm band (fcBand). */
export function fromFirmware(s: FwSettings): Partial<DeviceSettings> {
  return {
    poolGal: s.poolGal, clPct: s.clPct, acidPct: s.acidPct, fcTargetPpm: round((s.clMin + s.clMax) / 2, 2),
    phTargetLow: s.phMin, phTargetHigh: s.phMax,
  };
}
export function toFirmware(s: DeviceSettings): FwSettings {
  const [clMin, clMax] = fcBand(s.fcTargetPpm);
  return {
    poolGal: s.poolGal, clPct: s.clPct ?? 8.25, acidPct: s.acidPct ?? 5, clMin, clMax,
    phMin: s.phTargetLow, phMax: s.phTargetHigh,
  };
}
const FIRMWARE_KEYS = ['poolGal', 'clPct', 'acidPct', 'fcTargetPpm', 'phTargetLow', 'phTargetHigh'] as const;

const SETTINGS_REFUSAL: Record<string, string> = {
  POOL_SIZE: 'The controller refused the pool size (1 to 200,000 gallons).',
  CL_PERCENT: 'The controller refused the chlorine strength (0.5 to 20%).',
  ACID_PERCENT: 'The controller refused the acid strength (0.5 to 40%).',
  CL_RANGE: 'The controller refused the chlorine target (the band must stay between 0 and 10 ppm).',
  PH_RANGE: 'The controller refused the pH band (it must stay between 6 and 9).',
};

const ALERT_COPY: Record<FwAlertName, { key: AlertKey; severity: Severity; title: string; body: (s: FwSettings | null) => string }> = {
  NO_SETTINGS: {
    key: 'no_settings', severity: 'warning', title: 'Controller has no settings',
    body: () => 'The controller will not dose until it has your pool settings. Open Setup and send them.',
  },
  PH_SENSOR: {
    key: 'sensor_fault_ph', severity: 'warning', title: 'pH sensor problem',
    body: () => 'The controller is not getting a valid pH reading, so it will not add acid. Check the probe and its cable.',
  },
  CL_SENSOR: {
    key: 'sensor_fault_fc', severity: 'warning', title: 'Chlorine sensor problem',
    body: () => 'The chlorine sensor is not answering, so the controller will not add chlorine. Check its power and RS485 wiring.',
  },
  TEMP_SENSOR: {
    key: 'sensor_fault_temp', severity: 'info', title: 'Temperature sensor problem',
    body: () => 'The water temperature is not available. Dosing continues without temperature compensation.',
  },
  PH_LOW: {
    key: 'ph_out_of_range', severity: 'warning', title: 'pH is low',
    body: s => `pH is below ${s ? s.phMin.toFixed(1) : 'the target range'}. The controller can only lower pH, so raise it by hand.`,
  },
  CL_HIGH: {
    key: 'fc_out_of_range', severity: 'warning', title: 'Chlorine is high',
    body: s => `Chlorine is above ${s ? `${s.clMax.toFixed(1)} ppm` : 'the target range'}. The controller will not add more until it falls.`,
  },
  ACID_LOCKOUT: {
    key: 'dose_no_response', severity: 'safety', title: 'Acid pump stopped',
    body: () => 'The controller added acid 5 times and pH did not come back into range, so it stopped the acid pump. Check the tank and tubing, then resume dosing.',
  },
  CL_LOCKOUT: {
    key: 'dose_no_response', severity: 'safety', title: 'Chlorine pump stopped',
    body: () => 'The controller added chlorine 5 times and chlorine did not come back into range, so it stopped the chlorine pump. Check the tank and tubing, then resume dosing.',
  },
};

/** Turns a firmware command failure into a message for the screen. */
function friendly(e: unknown): Error {
  if (e instanceof LinkDown) return new Error('Not connected to the controller. Connect over Bluetooth and try again.');
  if (e instanceof NoReply) return new Error('The controller did not answer. Move closer and try again.');
  return e instanceof Error ? e : new Error(String(e));
}

export function createBleSource(ctl: BleController): DataSource {
  const { store, client } = ctl;
  const own = (id: string) => id === BLE_DEVICE_ID;
  const meta = (): SnapshotMeta => ({ fromCache: store.state.link !== 'connected', hasPendingWrites: false });

  const watch = <T>(compute: () => T, cb: (v: T, m: SnapshotMeta) => void): Unsubscribe => {
    const run = () => cb(compute(), meta());
    const offStore = store.subscribe(run);
    const offPhone = ctl.subscribePhone(run);
    const t = setTimeout(run, 0); // first value asynchronously, like the other sources
    return () => { clearTimeout(t); offStore(); offPhone(); };
  };

  const settings = (s: StoreState = store.state): DeviceSettings => ({
    ...ctl.phone.settings, ...(s.settings ? fromFirmware(s.settings) : {}), pausedDosing: s.paused ?? false,
  });

  function device(): Device {
    const s = store.state, p = ctl.phone, a = s.alertsActive;
    return {
      id: BLE_DEVICE_ID, ownerUid: BLE_UID, name: p.module?.name ?? 'Pool controller', fwVersion: 'ez_pool_final (Bluetooth)',
      createdAt: p.createdAt,
      settings: settings(s),
      status: {
        lastSeen: s.lastSeenMs ?? 0, flowOk: true, rssi: 0, lanIp: '',
        dosingState: s.paused ? 'paused' : a.ACID_LOCKOUT || a.CL_LOCKOUT || !s.settings ? 'blocked' : 'running',
        chlorineLow: false, acidLow: false, fcSensorOk: !a.CL_SENSOR, phSensorOk: !a.PH_SENSOR, tempSensorOk: !a.TEMP_SENSOR,
        settingsOnDevice: s.settings != null, lastCalibrationPh: p.lastCalibrationPh,
        lastCalibrationFc: p.lastCalibrationFc, fcOffsetPpm: p.fcOffsetPpm,
      },
      supply: {
        chlorine: { lastRefill: p.lastRefill.chlorine, pumpedSinceRefillMl: s.pumpedMl.CL },
        acid: { lastRefill: p.lastRefill.acid, pumpedSinceRefillMl: s.pumpedMl.ACID },
      },
      probe: p.probe,
    };
  }

  const reading = (r: StoreState['readings'][number]): Reading =>
    ({ id: `r${r.sampleTs}`, sampleTs: r.sampleTs, fc: r.fc, ph: r.ph, tempF: r.tempF, flowOk: true });

  const dose = (d: DoseRec): Dose => ({
    id: d.id, ts: d.ts, chem: chemOf(d.chem), ml: round(d.ml, 1), status: 'done', manual: d.manual,
    reason: d.kind === 'prime' ? 'manual_prime' : d.kind === 'manual' ? 'manual_owner' : d.chem === 'CL' ? 'below_target' : 'ph_high_correction',
    fcBefore: d.fcBefore ?? undefined, phBefore: d.phBefore ?? undefined,
    fcAfter: d.fcAfter ?? undefined, phAfter: d.phAfter ?? undefined,
  });

  function alerts(): Alert[] {
    const s = store.state, seen = new Set(ctl.phone.seenAlertIds);
    const one = (a: AlertRec): Alert => {
      const c = ALERT_COPY[a.name];
      return {
        id: a.id, ts: a.startTs, key: c.key, severity: c.severity, title: c.title, body: c.body(s.settings),
        resolvedTs: a.endTs, seen: seen.has(a.id),
      };
    };
    return [...Object.values(s.alertsActive).filter((a): a is AlertRec => !!a), ...s.alertHistory].map(one).sort((a, b) => b.ts - a.ts);
  }

  const doseMatches = (d: Dose, f: DoseFilter) => f === 'all' || (f === 'skipped' ? d.status === 'skipped' : d.chem === f);

  return {
    watchDevice: (id, cb) => watch(() => (own(id) ? device() : null), cb),
    watchLatestReading: (id, cb) => watch(() => (own(id) && store.state.latest ? reading(store.state.latest) : null), cb),
    watchReadings: (id, fromMs, cb) => watch(() => (own(id) ? store.state.readings.filter(r => r.sampleTs >= fromMs).map(reading) : []), cb),
    watchDoses: (id, q, cb) =>
      watch(() => (own(id) ? store.state.doses.map(dose).filter(d => doseMatches(d, q.filter)).slice(-q.limit).reverse() : []), cb),
    watchAlerts: (id, cb) => watch(() => (own(id) ? alerts() : []), cb),
    watchTests: (id, fromMs, cb) => watch(() => (own(id) ? ctl.phone.tests.filter(t => t.ts >= fromMs) : []), cb),
    watchRollups: (id, fromDate, cb) => watch(() => (own(id)
      ? computeRollups(store.state.readings.map(reading), store.state.doses.map(dose), settings().fcTargetPpm, ctl.phone.user.tz)
        .filter(r => r.date >= fromDate)
      : []), cb),
    watchUser: (_uid, cb) => watch(() => ({ ...ctl.phone.user }), cb),

    async updateSettings(id, patch) {
      if (!own(id)) return;
      const current = settings();
      const next = { ...current, ...patch };
      const firmwareChange = FIRMWARE_KEYS.some(k => patch[k] !== undefined && (patch[k] !== current[k] || !store.state.settings));
      try {
        if (firmwareChange) {
          const r = await client.set(toFirmware(next));
          if (r.t === 'err') throw new Error(SETTINGS_REFUSAL[r.reason] ?? `The controller refused the settings (${r.reason}).`);
        }
        // START also clears pump lockouts, so "resume" is sent even when the app already thinks dosing runs.
        if (patch.pausedDosing === true) await client.stop();
        if (patch.pausedDosing === false) await client.start();
      } catch (e) { throw friendly(e); }
      const local = { ...patch };
      delete local.pausedDosing; // the firmware's pause state is the only one
      ctl.updatePhone(p => ({ ...p, settings: { ...p.settings, ...local, updatedAt: Date.now() } }));
    },
    async markRefilled(id, chem) {
      if (!own(id)) return;
      store.markRefilled(chem === 'chlorine' ? 'CL' : 'ACID');
      ctl.updatePhone(p => ({ ...p, lastRefill: { ...p.lastRefill, [chem]: Date.now() } }));
    },
    async addTest(id, test) {
      if (!own(id)) return;
      ctl.updatePhone(p => ({ ...p, tests: [...p.tests, { ...test, id: `test-${test.ts}` }].slice(-500) }));
    },
    async markAlertSeen(id, alertId) {
      if (!own(id)) return;
      ctl.updatePhone(p => ({ ...p, seenAlertIds: [...p.seenAlertIds.filter(x => x !== alertId), alertId].slice(-300) }));
    },
    async updateProbe(id, patch) {
      if (!own(id)) return;
      ctl.updatePhone(p => ({ ...p, probe: { ...p.probe, ...patch } }));
    },
    async updateUser(_uid, patch) {
      ctl.updatePhone(p => ({ ...p, user: { ...p.user, ...patch } }));
    },
  };
}

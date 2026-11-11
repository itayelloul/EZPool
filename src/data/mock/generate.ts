/**
 * Builds a full mock database: 30 days of readings and doses from the simulator, plus device, owner tests,
 * alerts and daily rollups. Deterministic for a given anchor time and seed.
 */
import { DAY, HOUR, MIN, SPEC, driftDetected, mlToGal, sensorAt } from '../../lib/formulas';
import type { Alert, Device, DeviceSettings, Dose, OwnerTest, Reading, UserProfile } from '../types';
import { PoolSimulator, floorToStep, scriptedEvents, startOfLocalDay } from './simulator';

export interface MockDb {
  device: Device;
  readings: Reading[];
  doses: Dose[];
  alerts: Alert[];
  tests: OwnerTest[];
  user: UserProfile;
  sim: PoolSimulator;
  /** sampleTs of the last simulated step. */
  simTs: number;
}

export const MOCK_UID = 'demo-owner';

export const DEFAULT_SETTINGS: DeviceSettings = {
  poolGal: 15000, surface: 'plaster', fcTargetPpm: 2.0, phTargetLow: SPEC.phTarget[0], phTargetHigh: SPEC.phTarget[1],
  dailyChlorineLimitMl: 4000, pausedDosing: false, pumpGpm: 75, capacityGal: SPEC.chlorineTankGal, updatedAt: 0, rev: 1,
};

export function generateMockDb(deviceId: string, nowMs: number, opts: { days?: number; seed?: number } = {}): MockDb {
  const days = opts.days ?? 30;
  const end = floorToStep(nowMs);
  const start = end - days * DAY;
  const chlorineRefill = startOfLocalDay(nowMs) - 12 * DAY + 9 * HOUR;
  const acidRefill = startOfLocalDay(nowMs) - 20 * DAY + 9 * HOUR;
  const settings = { ...DEFAULT_SETTINGS, updatedAt: start };
  const sim = new PoolSimulator(scriptedEvents(nowMs), chlorineRefill, opts.seed ?? 42);

  const readings: Reading[] = [];
  const doses: Dose[] = [];
  const alerts: Alert[] = [];
  const doseIdx = new Map<string, number>();
  for (let t = start; t <= end; t += SPEC.sampleIntervalMin * MIN) {
    const out = sim.step(t, settings);
    if (out.reading) readings.push(out.reading);
    for (const d of out.doses) { doseIdx.set(d.id, doses.length); doses.push(d); }
    for (const u of out.doseUpdates) doses[doseIdx.get(u.id)!] = u;
    alerts.push(...out.alerts);
  }

  const pumped = (chem: Dose['chem'], since: number) =>
    doses.filter(d => d.chem === chem && d.status === 'done' && d.ts >= since).reduce((s, d) => s + d.ml, 0);

  // Owner tests: one in tolerance 6 days ago, one that shows possible drift yesterday.
  const fcSeries = readings.map(r => ({ tMs: r.sampleTs, v: r.fc }));
  const tests: OwnerTest[] = [];
  const addTest = (ts: number, offset: number) => {
    const sensor = sensorAt(fcSeries, ts);
    const value = Math.round(((sensor ?? 2) + offset) * 10) / 10;
    tests.push({
      id: `test-${ts}`, ts, kind: 'fc', value, method: 'dpd', calibrated: false,
      sensorValueAtTest: sensor, delta: sensor == null ? null : value - sensor,
    });
    return { sensor, value };
  };
  addTest(startOfLocalDay(nowMs) - 6 * DAY + 18 * HOUR + 7 * MIN, 0.2);
  const drift = addTest(startOfLocalDay(nowMs) - 1 * DAY + 18 * HOUR + 7 * MIN, 0.7);
  if (drift.sensor != null && driftDetected('fc', drift.sensor, drift.value)) {
    alerts.push({
      id: 'alert-drift', ts: startOfLocalDay(nowMs) - 1 * DAY + 18 * HOUR + 8 * MIN, key: 'sensor_drift_fc',
      severity: 'warning', title: 'Possible chlorine sensor drift',
      body: `Your test read ${drift.value.toFixed(1)} ppm and the sensor read ${drift.sensor.toFixed(1)} ppm. Retest with a fresh sample. If it still differs, recalibrate.`,
      seen: false,
    });
  }

  const chlorinePumped = pumped('chlorine', chlorineRefill);
  const capacity = settings.capacityGal ?? SPEC.chlorineTankGal;
  const device: Device = {
    id: deviceId, ownerUid: MOCK_UID, name: 'Backyard pool', fwVersion: '0.3.0-mock', createdAt: start,
    settings,
    status: {
      lastSeen: end, flowOk: sim.pumpOn(end), rssi: -58, lanIp: '192.168.1.42',
      dosingState: settings.pausedDosing ? 'paused' : 'running',
      chlorineLow: capacity - mlToGal(chlorinePumped) <= SPEC.chlorineReserveGal,
      acidLow: false, fcSensorOk: true, phSensorOk: true, binTempF: 84,
      lastCalibrationPh: startOfLocalDay(nowMs) - 18 * DAY + 10 * HOUR,
      settingsRevApplied: settings.rev, binStrengthPct: round1(sim.binStrengthPct(end)), phSlopePct: 97,
    },
    supply: {
      chlorine: { lastRefill: chlorineRefill, pumpedSinceRefillMl: chlorinePumped },
      acid: { lastRefill: acidRefill, pumpedSinceRefillMl: pumped('acid', acidRefill) },
    },
    probe: { phInstalled: startOfLocalDay(nowMs) - 140 * DAY },
  };

  const user: UserProfile = {
    email: 'owner@example.com', displayName: 'Pool owner', createdAt: start, fcmTokens: [], notifyPush: true,
    notifyEmail: false, quietStartMin: 22 * 60, quietEndMin: 7 * 60,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };

  return { device, readings, doses, alerts, tests, user, sim, simTs: end };
}

const round1 = (v: number) => Math.round(v * 10) / 10;

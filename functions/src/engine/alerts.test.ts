import { DAY, HOUR, MIN } from '../shared/formulas';
import type { DeviceSettings, DeviceStatus, Reading } from '../shared/types';
import {
  evaluateProbe, lowSwitchCorrectionMl, evaluateDose, evaluateReading, evaluateStale, evaluateStatus, evaluateTest, expiredEventAlerts, minuteOfDayInTz,
  notifyPlan, quietSummary, type NotifyPrefs,
} from './alerts';

const settings: DeviceSettings = {
  poolGal: 15000, surface: 'plaster', fcTargetPpm: 2, phTargetLow: 7.2, phTargetHigh: 7.8,
  dailyChlorineLimitMl: 4000, pausedDosing: false, updatedAt: 0,
};
const r = (t: number, fc: number, ph = 7.5, flowOk = true): Reading => ({ id: String(t), sampleTs: t, fc, ph, tempF: 82, flowOk });
const keys = (a: { raise: { key: string }[] }) => a.raise.map(x => x.key);

describe('readings', () => {
  test('a single out-of-range reading does not alert; two in a row do', () => {
    expect(keys(evaluateReading(r(15 * MIN, 0.6), [r(0, 1.8)], settings))).toEqual([]);
    const a = evaluateReading(r(30 * MIN, 0.6), [r(15 * MIN, 0.7)], settings);
    expect(a.raise).toMatchObject([{ key: 'fc_out_of_range', severity: 'warning', title: 'Chlorine is low' }]);
  });

  test('FC at or above 10 ppm is a safety alert', () => {
    expect(evaluateReading(r(30 * MIN, 10.2), [r(15 * MIN, 9.9)], settings).raise[0].severity).toBe('safety');
  });

  test('back in range resolves', () => {
    expect(evaluateReading(r(30 * MIN, 2.1), [r(15 * MIN, 0.7)], settings).resolve).toEqual(
      expect.arrayContaining(['fc_out_of_range', 'ph_out_of_range']));
  });

  test('pH warning inside 7.0 to 8.0, safety outside', () => {
    expect(evaluateReading(r(30 * MIN, 2, 7.9), [r(15 * MIN, 2, 7.85)], settings).raise[0])
      .toMatchObject({ key: 'ph_out_of_range', severity: 'warning', title: 'pH is high' });
    expect(evaluateReading(r(30 * MIN, 2, 8.1), [r(15 * MIN, 2, 8.05)], settings).raise[0].severity).toBe('safety');
  });

  test('acceptance 6: algae alert for a 1.3 ppm overnight drop, not for 0.8 ppm', () => {
    const night = 7 * HOUR;
    expect(keys(evaluateReading(r(night, 1.7), [r(0, 3.0)], settings))).toContain('algae_overnight_drop');
    expect(keys(evaluateReading(r(night, 2.2), [r(0, 3.0)], settings))).not.toContain('algae_overnight_drop');
  });

  test('chlorine added during the gap counts toward the loss (Table B-3)', () => {
    // The device expected 400 mL to add about 0.88 ppm, so an apparent 0.6 ppm drop is really about 1.5 ppm consumed.
    const dose = { id: 'd', ts: HOUR, chem: 'chlorine' as const, ml: 400, expectedFcRisePpm: 0.88, status: 'done' as const, reason: 'below_target' as const, manual: false };
    expect(keys(evaluateReading(r(7 * HOUR, 2.4), [r(0, 3.0)], settings))).not.toContain('algae_overnight_drop');
    expect(keys(evaluateReading(r(7 * HOUR, 2.4), [r(0, 3.0)], settings, [dose]))).toContain('algae_overnight_drop');
  });

  test('no algae check without a pump stop', () => {
    expect(keys(evaluateReading(r(15 * MIN, 1.7), [r(0, 3.0)], settings))).not.toContain('algae_overnight_drop');
  });
});

describe('status', () => {
  const status: DeviceStatus = {
    lastSeen: 0, flowOk: true, rssi: -60, lanIp: '192.168.1.2', dosingState: 'running',
    chlorineLow: false, acidLow: false, fcSensorOk: true, phSensorOk: true,
  };
  test('healthy status resolves everything including offline', () => {
    const a = evaluateStatus(status);
    expect(a.raise).toEqual([]);
    expect(a.resolve).toEqual(expect.arrayContaining(['device_offline', 'flow_lost', 'tank_low_chlorine', 'sensor_fault_ph']));
  });
  test('flow loss, low tank and sensor fault raise', () => {
    expect(keys(evaluateStatus({ ...status, flowOk: false, chlorineLow: true, fcSensorOk: false }))).toEqual(
      ['flow_lost', 'tank_low_chlorine', 'sensor_fault_fc']);
  });
  test('offline after 60 minutes without a heartbeat', () => {
    expect(keys(evaluateStale(60 * MIN, 0))).toEqual([]);
    expect(keys(evaluateStale(61 * MIN, 0))).toEqual(['device_offline']);
  });
  test('event alerts expire after a day', () => {
    expect(expiredEventAlerts([{ key: 'algae_overnight_drop', ts: 0 }, { key: 'flow_lost', ts: 0 }], DAY + 1))
      .toEqual(['algae_overnight_drop']);
  });
});

describe('owner tests', () => {
  const series = [r(0, 2.0, 7.5), r(15 * MIN, 2.0, 7.5)];
  test('acceptance 7: drift for 0.6 ppm FC or 0.11 pH, not 0.4 ppm or 0.09 pH', () => {
    expect(keys(evaluateTest({ ts: 7 * MIN, kind: 'fc', value: 2.6 }, series, []))).toEqual(['sensor_drift_fc']);
    expect(keys(evaluateTest({ ts: 7 * MIN, kind: 'fc', value: 2.4 }, series, []))).toEqual([]);
    expect(keys(evaluateTest({ ts: 7 * MIN, kind: 'ph', value: 7.61 }, series, []))).toEqual(['sensor_drift_ph']);
    expect(keys(evaluateTest({ ts: 7 * MIN, kind: 'ph', value: 7.59 }, series, []))).toEqual([]);
  });
  test('second exceedance within 7 days escalates to recalibrate', () => {
    const first = evaluateTest({ ts: 7 * MIN, kind: 'fc', value: 2.6 }, series, []);
    expect(first.raise[0].title).toBe('Possible chlorine sensor drift');
    const second = evaluateTest({ ts: 7 * MIN, kind: 'fc', value: 2.6 }, series,
      [{ ts: 0, value: 2.7, sensorValueAtTest: 2.0 }]);
    expect(second.raise[0].title).toBe('Recalibrate the chlorine sensor');
  });
  test('no nearby reading means no verdict', () => {
    const t = evaluateTest({ ts: 5 * HOUR, kind: 'fc', value: 9 }, series, []);
    expect(t.sensor).toBeNull();
    expect(t.raise).toEqual([]);
  });
});

test('blocked overdose is a safety alert', () => {
  expect(evaluateDose({ status: 'skipped', reason: 'skipped_would_exceed_fc_10', fcBefore: 9.7 }).raise[0])
    .toMatchObject({ key: 'fc_overdose_blocked', severity: 'safety' });
  expect(evaluateDose({ status: 'done', reason: 'below_target' }).raise).toEqual([]);
});

describe('notifications', () => {
  const prefs: NotifyPrefs = {
    notifyPush: true, notifyEmail: false, quietStartMin: 22 * 60, quietEndMin: 7 * 60, tz: 'America/New_York',
    hasPushTokens: true, hasEmail: true,
  };
  // 2026-07-01 03:00 UTC = 23:00 New York (EDT); 16:00 UTC = 12:00 New York.
  const night = Date.UTC(2026, 6, 1, 3, 0), noon = Date.UTC(2026, 6, 1, 16, 0);

  test('time zone conversion', () => {
    expect(minuteOfDayInTz(night, 'America/New_York')).toBe(23 * 60);
    expect(minuteOfDayInTz(night, 'Not/AZone')).toBe(3 * 60);
  });
  test('acceptance 8: quiet hours across midnight hold warnings but not safety alerts', () => {
    expect(notifyPlan('warning', prefs, night)).toMatchObject({ push: false, held: true, quiet: true });
    expect(notifyPlan('safety', prefs, night)).toMatchObject({ push: true, email: true, held: false });
    expect(notifyPlan('warning', prefs, noon)).toMatchObject({ push: true, email: false, held: false });
  });
  test('toggles off: warnings are not sent, safety still is', () => {
    const off = { ...prefs, notifyPush: false, notifyEmail: false };
    expect(notifyPlan('warning', off, noon)).toMatchObject({ push: false, email: false, held: false });
    expect(notifyPlan('safety', off, noon)).toMatchObject({ push: true, email: true });
  });
  test('quiet summary', () => {
    expect(quietSummary([])).toBeNull();
    expect(quietSummary(['A', 'B'])!.title).toBe('2 pool alerts during quiet hours');
  });
});

describe('probe and supply', () => {
  const installed = Date.UTC(2026, 0, 15);
  test('no reminder before 5 months, info at 5, warning at 6', () => {
    expect(evaluateProbe(installed, Date.UTC(2026, 4, 1))).toEqual({ raise: [], resolve: ['ph_probe_replace'] });
    expect(evaluateProbe(installed, Date.UTC(2026, 5, 20)).raise[0]).toMatchObject({ severity: 'info' });
    expect(evaluateProbe(installed, Date.UTC(2026, 6, 16)).raise[0]).toMatchObject({ severity: 'warning', title: 'Replace the pH probe' });
  });
  test('low switch trip snaps the estimate to the reserve, once', () => {
    expect(lowSwitchCorrectionMl('chlorine', false, true)).toBeCloseTo(11.5 * 3785.411784, 3);
    expect(lowSwitchCorrectionMl('chlorine', false, true, 15)).toBeCloseTo(14 * 3785.411784, 3);
    expect(lowSwitchCorrectionMl('acid', false, true)).toBeCloseTo(0.75 * 3785.411784, 3);
    expect(lowSwitchCorrectionMl('chlorine', true, true)).toBeNull();
    expect(lowSwitchCorrectionMl('chlorine', false, false)).toBeNull();
  });
});

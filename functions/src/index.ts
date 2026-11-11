/**
 * EZ Pool Cloud Functions (Build Plan Section 4.5). Every function here only observes and notifies:
 * none computes, schedules or queues a dose (constraint 2), and none reacts to forecasts or predictions.
 */
import { initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { logger } from 'firebase-functions';
import { setGlobalOptions } from 'firebase-functions/v2';
import { onDocumentCreated, onDocumentWritten } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import {
  ALERT_RULES, evaluateDose, evaluateProbe, evaluateReading, evaluateStale, evaluateStatus, evaluateTest,
  expiredEventAlerts, lowSwitchCorrectionMl, notifyPlan, quietSummary, type AlertActions,
} from './engine/alerts';
import { toDose, toMs, toReading, toSettings, toStatus, ts } from './convert';
import { loadOwner, pushTo, sendAlert } from './notify';
import { HOUR, MIN } from './shared/formulas';
import { dayBoundsInTz, dayKeyInTz, rollupForDay } from './shared/rollups';
import type { AlertKey, OwnerTest } from './shared/types';
import { applyActions } from './store';

initializeApp();
setGlobalOptions({ maxInstances: 10 });
const db = getFirestore();
const messaging = getMessaging();

async function act(deviceId: string, actions: AlertActions, nowMs = Date.now()) {
  const raised = await applyActions(db, deviceId, actions, nowMs);
  for (const r of raised) {
    try { await sendAlert(db, messaging, deviceId, r.id, r.draft, nowMs); } catch (e) {
      logger.error('sendAlert failed', { deviceId, alertId: r.id, error: String(e) });
    }
  }
}

/** New reading: stamp receivedTs, check ranges (within 15 min, Table B-1) and the overnight algae drop. */
export const onReading = onDocumentCreated('devices/{deviceId}/readings/{readingId}', async event => {
  const snap = event.data;
  if (!snap) return;
  const { deviceId } = event.params;
  await snap.ref.update({ receivedTs: FieldValue.serverTimestamp() });

  const reading = toReading(snap.id, snap.data());
  const device = await db.doc(`devices/${deviceId}`).get();
  const prevSnap = await db.collection(`devices/${deviceId}/readings`)
    .where('sampleTs', '<', ts(reading.sampleTs)).orderBy('sampleTs', 'desc')
    .limit(Math.max(1, ALERT_RULES.consecutiveReadings - 1)).get();
  const previous = prevSnap.docs.map(d => toReading(d.id, d.data()));
  const between = previous[0]
    ? (await db.collection(`devices/${deviceId}/doses`)
      .where('ts', '>', ts(previous[0].sampleTs)).where('ts', '<=', ts(reading.sampleTs)).get())
      .docs.map(d => toDose(d.id, d.data())).filter(d => d.chem === 'chlorine' && d.status === 'done')
    : [];
  await act(deviceId, evaluateReading(reading, previous, toSettings(device.get('settings')), between));
});

/** Device document write: status changes drive flow, tank, sensor and offline alerts. */
export const onStatus = onDocumentWritten('devices/{deviceId}', async event => {
  const before = event.data?.before.get('status');
  const after = event.data?.after.get('status');
  if (!after || JSON.stringify(before) === JSON.stringify(after)) return; // our own alertsActive writes land here too
  const { deviceId } = event.params;

  // A low switch that just tripped means the tank is at its reserve: correct the estimate (Section 6.7).
  const capacityGal = event.data?.after.get('settings.capacityGal') as number | undefined;
  const fix: Record<string, number> = {};
  const cl = lowSwitchCorrectionMl('chlorine', before?.chlorineLow === true, after.chlorineLow === true, capacityGal);
  const ac = lowSwitchCorrectionMl('acid', before?.acidLow === true, after.acidLow === true);
  if (cl != null) fix['supply.chlorine.pumpedSinceRefillMl'] = cl;
  if (ac != null) fix['supply.acid.pumpedSinceRefillMl'] = ac;
  if (Object.keys(fix).length) await db.doc(`devices/${deviceId}`).update(fix);

  await act(deviceId, evaluateStatus(toStatus(after)));
});

/** Owner test: drift against the logged sensor value (Section 6.10). Server re-derives the sensor value. */
export const onTestCreate = onDocumentCreated('devices/{deviceId}/tests/{testId}', async event => {
  const snap = event.data;
  if (!snap) return;
  const { deviceId } = event.params;
  const t = snap.data() as OwnerTest & { ts: unknown };
  const tMs = toMs(t.ts);
  if (t.kind === 'temp') return;
  const readings = (await db.collection(`devices/${deviceId}/readings`)
    .where('sampleTs', '>=', ts(tMs - 30 * MIN)).where('sampleTs', '<=', ts(tMs + 30 * MIN)).orderBy('sampleTs').get())
    .docs.map(d => toReading(d.id, d.data()));
  const earlier = (await db.collection(`devices/${deviceId}/tests`)
    .where('ts', '>=', ts(tMs - ALERT_RULES.driftEscalationWindowMs)).get())
    .docs.filter(d => d.id !== snap.id && d.get('kind') === t.kind)
    .map(d => ({ ts: toMs(d.get('ts')), value: Number(d.get('value')), sensorValueAtTest: d.get('sensorValueAtTest') ?? null }));
  const status = (await db.doc(`devices/${deviceId}`).get()).get('status') as Record<string, unknown> | undefined;
  const lastCal = toMs(status?.[t.kind === 'fc' ? 'lastCalibrationFc' : 'lastCalibrationPh']);
  const result = evaluateTest({ ts: tMs, kind: t.kind, value: Number(t.value) }, readings, earlier,
    Number.isNaN(lastCal) ? undefined : lastCal);
  await snap.ref.update({
    sensorValueAtTest: result.sensor, delta: result.sensor == null ? null : Number(t.value) - result.sensor,
  });
  // The owner had the device recalibrate to this test, so the sensor now matches it: close any drift alert.
  if (t.calibrated) await act(deviceId, { raise: [], resolve: [t.kind === 'fc' ? 'sensor_drift_fc' : 'sensor_drift_ph'] });
  else await act(deviceId, result);
});

/** Dose written by the device: add to the tank's pumped volume (Section 6.7) and flag blocked overdoses. */
export const onDoseCreate = onDocumentCreated('devices/{deviceId}/doses/{doseId}', async event => {
  const snap = event.data;
  if (!snap) return;
  const { deviceId } = event.params;
  const dose = toDose(snap.id, snap.data());
  if (dose.status === 'done' && dose.ml > 0) {
    const ref = db.doc(`devices/${deviceId}`);
    await db.runTransaction(async tx => {
      const dev = await tx.get(ref);
      const lastRefill = toMs(dev.get(`supply.${dose.chem}.lastRefill`));
      if (!Number.isNaN(lastRefill) && dose.ts < lastRefill) return; // dosed before the refill the owner confirmed
      tx.update(ref, { [`supply.${dose.chem}.pumpedSinceRefillMl`]: FieldValue.increment(dose.ml) });
    });
  }
  await act(deviceId, evaluateDose(dose));
});

/** Every 15 min: offline devices, expiring event alerts, and quiet-hours summaries. */
export const staleDeviceCheck = onSchedule('every 15 minutes', async () => {
  const nowMs = Date.now();
  const devices = await db.collection('devices').get();
  for (const dev of devices.docs) {
    const deviceId = dev.id;
    try {
      const lastSeen = toMs(dev.get('status.lastSeen'));
      if (!Number.isNaN(lastSeen)) await act(deviceId, evaluateStale(nowMs, lastSeen), nowMs);

      const active: Record<string, string> = dev.get('alertsActive') ?? {};
      const ids = Object.values(active);
      if (ids.length) {
        const docs = await db.getAll(...ids.map(id => db.doc(`devices/${deviceId}/alerts/${id}`)));
        const expired = expiredEventAlerts(
          docs.filter(d => d.exists).map(d => ({ key: d.get('key') as AlertKey, ts: toMs(d.get('ts')) })), nowMs);
        if (expired.length) await act(deviceId, { raise: [], resolve: expired }, nowMs);
      }

      const held = await db.collection(`devices/${deviceId}/alerts`).where('notifyHeld', '==', true).get();
      if (!held.empty) {
        const owner = await loadOwner(db, deviceId);
        if (owner && !notifyPlan('warning', owner.prefs, nowMs).quiet) {
          const summary = quietSummary(held.docs.map(d => String(d.get('title'))));
          if (summary && owner.prefs.notifyPush) {
            await pushTo(db, messaging, owner, { ...summary, data: { deviceId, kind: 'quiet_summary' } });
          }
          const batch = db.batch();
          held.docs.forEach(d => batch.update(d.ref, { notifyHeld: false }));
          await batch.commit();
        }
      }
    } catch (e) {
      logger.error('staleDeviceCheck failed for device', { deviceId, error: String(e) });
    }
  }
});

/**
 * Hourly at :10: rewrite today's rollup so far and, in the first run after local midnight, finish yesterday's
 * (Section 4.1). Days are the owner's local days. Also runs the daily pH probe-age check (Section 6.12).
 */
export const dailyRollup = onSchedule('10 * * * *', async () => {
  const nowMs = Date.now();
  const devices = await db.collection('devices').get();
  for (const dev of devices.docs) {
    const deviceId = dev.id;
    try {
      const owner = await loadOwner(db, deviceId);
      const tz = owner?.prefs.tz ?? 'UTC';
      const target = toSettings(dev.get('settings')).fcTargetPpm;
      const [todayStart] = dayBoundsInTz(nowMs, tz);
      const windows: [number, number][] = [[todayStart, nowMs]];
      if (nowMs - todayStart < HOUR) windows.push([dayBoundsInTz(todayStart - 1, tz)[0], todayStart]);
      for (const [from, to] of windows) await writeRollup(deviceId, from, to, target, tz);
      await act(deviceId, evaluateProbe(toMs(dev.get('probe.phInstalled')), nowMs), nowMs);
    } catch (e) {
      logger.error('dailyRollup failed for device', { deviceId, error: String(e) });
    }
  }
});

async function writeRollup(deviceId: string, fromMs: number, toMs_: number, fcTarget: number, tz: string) {
  const dev = db.doc(`devices/${deviceId}`);
  const [readings, doses] = await Promise.all([
    dev.collection('readings').where('sampleTs', '>=', ts(fromMs)).where('sampleTs', '<', ts(toMs_)).get(),
    dev.collection('doses').where('ts', '>=', ts(fromMs)).where('ts', '<', ts(toMs_)).get(),
  ]);
  const date = dayKeyInTz(fromMs, tz);
  const rollup = rollupForDay(date, readings.docs.map(d => toReading(d.id, d.data())), doses.docs.map(d => toDose(d.id, d.data())), fcTarget);
  // Firestore cannot store NaN; days without readings store nulls for the averages.
  const clean = Object.fromEntries(Object.entries(rollup).map(([k, v]) => [k, typeof v === 'number' && !Number.isFinite(v) ? null : v]));
  await dev.collection('rollups').doc(date).set({ ...clean, updatedAt: FieldValue.serverTimestamp() });
}

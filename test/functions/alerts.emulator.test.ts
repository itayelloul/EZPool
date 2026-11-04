/**
 * End-to-end Cloud Functions tests in the Functions + Firestore emulators: `npm run test:functions`.
 * Writes go through security rules as the device or owner would make them; the triggers do the rest.
 */
import {
  initializeTestEnvironment, type RulesTestContext, type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  Timestamp, addDoc, collection, doc, getDoc, getDocs, setDoc, updateDoc,
} from 'firebase/firestore';
import fs from 'fs';
import path from 'path';

let env: RulesTestEnvironment;
const MIN = 60_000;
const T0 = Date.UTC(2026, 6, 1, 16, 0); // noon in New York, outside the owner's quiet hours

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-ezpool',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '../../firestore.rules'), 'utf8') },
  });
});
afterAll(() => env.cleanup());

let n = 0;
async function seedDevice(user: Record<string, unknown> = {}) {
  const id = `dev-${Date.now()}-${n++}`;
  await env.withSecurityRulesDisabled(async (ctx: RulesTestContext) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users', 'alice'), {
      email: 'alice@example.com', fcmTokens: [], notifyPush: true, notifyEmail: true,
      quietStartMin: 0, quietEndMin: 0, tz: 'America/New_York', ...user,
    });
    await setDoc(doc(db, 'devices', id), {
      ownerUid: 'alice', name: 'Pool', fwVersion: '0.3.0', createdAt: Timestamp.fromMillis(0),
      settings: { poolGal: 15000, fcTargetPpm: 2, phTargetLow: 7.2, phTargetHigh: 7.8, pausedDosing: false },
      status: { lastSeen: Timestamp.fromMillis(T0), flowOk: true, chlorineLow: false, acidLow: false, fcSensorOk: true, phSensorOk: true },
      supply: { chlorine: { lastRefill: Timestamp.fromMillis(0), pumpedSinceRefillMl: 0 }, acid: { lastRefill: Timestamp.fromMillis(0), pumpedSinceRefillMl: 0 } },
      probe: { phInstalled: Timestamp.fromMillis(0) },
    });
  });
  const device = env.authenticatedContext(`device-${id}`, { deviceId: id }).firestore();
  const owner = env.authenticatedContext('alice').firestore();
  return { id, device, owner };
}

async function waitFor<T>(fn: () => Promise<T | undefined | false>, timeoutMs = 15_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for the Cloud Function');
    await new Promise(r => setTimeout(r, 250));
  }
}

async function alerts(id: string) {
  let out: { key: string; resolvedTs?: unknown; severity: string; title: string }[] = [];
  await env.withSecurityRulesDisabled(async ctx => {
    out = (await getDocs(collection(ctx.firestore(), 'devices', id, 'alerts'))).docs.map(d => d.data() as typeof out[0]);
  });
  return out;
}

const reading = (t: number, fc: number, ph = 7.5) => ({ sampleTs: Timestamp.fromMillis(t), fc, ph, tempF: 82, flowOk: true });

test('two low chlorine readings raise one alert, stamp receivedTs, and queue an email', async () => {
  const { id, device } = await seedDevice();
  await setDoc(doc(device, 'devices', id, 'readings', String(T0)), reading(T0, 0.6));
  await setDoc(doc(device, 'devices', id, 'readings', String(T0 + 15 * MIN)), reading(T0 + 15 * MIN, 0.6));
  const a = await waitFor(async () => (await alerts(id)).find(x => x.key === 'fc_out_of_range'));
  expect(a.title).toBe('Chlorine is low');
  await setDoc(doc(device, 'devices', id, 'readings', String(T0 + 30 * MIN)), reading(T0 + 30 * MIN, 0.5));
  await waitFor(async () => {
    let r: unknown;
    await env.withSecurityRulesDisabled(async ctx => { r = (await getDoc(doc(ctx.firestore(), 'devices', id, 'readings', String(T0 + 30 * MIN)))).get('receivedTs'); });
    return r;
  });
  expect((await alerts(id)).filter(x => x.key === 'fc_out_of_range')).toHaveLength(1); // idempotent
  const mail = await waitFor(async () => {
    let docs: { to: string; message: { subject: string } }[] = [];
    await env.withSecurityRulesDisabled(async ctx => {
      docs = (await getDocs(collection(ctx.firestore(), 'mail'))).docs.map(d => d.data() as typeof docs[0]);
    });
    return docs.find(m => m.message.subject === 'EZ Pool: Chlorine is low');
  });
  expect(mail.to).toBe('alice@example.com');
});

test('flow loss raises and clears from status writes', async () => {
  const { id, device } = await seedDevice();
  await updateDoc(doc(device, 'devices', id), { 'status.flowOk': false, 'status.lastSeen': Timestamp.fromMillis(T0 + MIN) });
  await waitFor(async () => (await alerts(id)).find(x => x.key === 'flow_lost' && !x.resolvedTs));
  await updateDoc(doc(device, 'devices', id), { 'status.flowOk': true, 'status.lastSeen': Timestamp.fromMillis(T0 + 2 * MIN) });
  await waitFor(async () => (await alerts(id)).find(x => x.key === 'flow_lost' && x.resolvedTs));
});

test('a done dose adds to the tank estimate; a blocked overdose is a safety alert', async () => {
  const { id, device } = await seedDevice();
  await addDoc(collection(device, 'devices', id, 'doses'), {
    ts: Timestamp.fromMillis(T0), chem: 'chlorine', ml: 303, status: 'done', reason: 'below_target', manual: false,
  });
  await waitFor(async () => {
    let ml = 0;
    await env.withSecurityRulesDisabled(async ctx => { ml = (await getDoc(doc(ctx.firestore(), 'devices', id))).get('supply.chlorine.pumpedSinceRefillMl'); });
    return ml === 303;
  });
  await addDoc(collection(device, 'devices', id, 'doses'), {
    ts: Timestamp.fromMillis(T0 + MIN), chem: 'chlorine', ml: 0, status: 'skipped', reason: 'skipped_would_exceed_fc_10', fcBefore: 9.7, manual: false,
  });
  const a = await waitFor(async () => (await alerts(id)).find(x => x.key === 'fc_overdose_blocked'));
  expect(a.severity).toBe('safety');
});

test('owner test that disagrees with the sensor raises drift, with the sensor value from the server', async () => {
  const { id, device, owner } = await seedDevice();
  await setDoc(doc(device, 'devices', id, 'readings', String(T0)), reading(T0, 2.0));
  await setDoc(doc(device, 'devices', id, 'readings', String(T0 + 15 * MIN)), reading(T0 + 15 * MIN, 2.0));
  const t = await addDoc(collection(owner, 'devices', id, 'tests'), {
    ts: Timestamp.fromMillis(T0 + 7 * MIN), kind: 'fc', value: 2.7, method: 'dpd',
    sensorValueAtTest: 9.9, delta: 0, calibrated: false, // a wrong app value is overwritten by the server
  });
  await waitFor(async () => (await alerts(id)).find(x => x.key === 'sensor_drift_fc'));
  let sensor: unknown;
  await env.withSecurityRulesDisabled(async ctx => { sensor = (await getDoc(doc(ctx.firestore(), t.path))).get('sensorValueAtTest'); });
  expect(sensor).toBeCloseTo(2.0);
});


test('a tripped low switch snaps the supply estimate to the reserve and raises a tank alert', async () => {
  const { id, device } = await seedDevice();
  await updateDoc(doc(device, 'devices', id), { 'status.chlorineLow': true, 'status.lastSeen': Timestamp.fromMillis(T0 + MIN) });
  await waitFor(async () => (await alerts(id)).find(x => x.key === 'tank_low_chlorine' && !x.resolvedTs));
  let ml = 0;
  await env.withSecurityRulesDisabled(async ctx => { ml = (await getDoc(doc(ctx.firestore(), 'devices', id))).get('supply.chlorine.pumpedSinceRefillMl'); });
  expect(ml).toBeCloseTo(11.5 * 3785.411784, 0); // 12.5 gal bin minus the 1 gal reserve
});

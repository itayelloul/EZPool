/**
 * Firestore security rules tests (Build Plan Section 4.2). Run with `npm run test:rules`, which starts the
 * Firestore emulator. Covers: owner isolation, device-only writes, no owner dose writes, no command collection,
 * and no location fields in settings or user profiles.
 */
import {
  assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, increment, setDoc, updateDoc } from 'firebase/firestore';
import fs from 'fs';
import path from 'path';

let env: RulesTestEnvironment;
const DEV = 'dev1';

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-ezpool',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '../../firestore.rules'), 'utf8') },
  });
});
afterAll(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'devices', DEV), {
      ownerUid: 'alice', name: 'Pool', fwVersion: '0.3.0', createdAt: 0,
      settings: { poolGal: 15000, fcTargetPpm: 2, pausedDosing: false },
      status: { lastSeen: 0, flowOk: true },
      supply: { chlorine: { lastRefill: 0, pumpedSinceRefillMl: 0 }, acid: { lastRefill: 0, pumpedSinceRefillMl: 0 } },
      probe: { phInstalled: 0 },
    });
    await setDoc(doc(db, 'devices', DEV, 'alerts', 'a1'), { key: 'flow_lost', seen: false, title: 't', body: 'b' });
    await setDoc(doc(db, 'devices', DEV, 'doses', 'd1'), { chem: 'chlorine', ml: 300, status: 'done', manual: false });
  });
});

const alice = () => env.authenticatedContext('alice').firestore();
const bob = () => env.authenticatedContext('bob').firestore();
const device = () => env.authenticatedContext('device-dev1', { deviceId: DEV }).firestore();

test('only the owner can read the device', async () => {
  await assertSucceeds(getDoc(doc(alice(), 'devices', DEV)));
  await assertFails(getDoc(doc(bob(), 'devices', DEV)));
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'devices', DEV)));
});

test('owner can pause dosing from anywhere (settings write)', async () => {
  await assertSucceeds(updateDoc(doc(alice(), 'devices', DEV), { 'settings.pausedDosing': true }));
  await assertFails(updateDoc(doc(bob(), 'devices', DEV), { 'settings.pausedDosing': true }));
});

test('owner saves count up settings.rev; only the device acknowledges it', async () => {
  await assertSucceeds(updateDoc(doc(alice(), 'devices', DEV), { 'settings.poolGal': 16000, 'settings.rev': increment(1) }));
  await assertFails(updateDoc(doc(alice(), 'devices', DEV), { 'settings.rev': 'two' }));
  await assertFails(updateDoc(doc(alice(), 'devices', DEV), { 'status.settingsRevApplied': 1 }));
  await assertSucceeds(updateDoc(doc(device(), 'devices', DEV), { 'status.settingsRevApplied': 1 }));
});

test('owner cannot write status or ownership', async () => {
  await assertFails(updateDoc(doc(alice(), 'devices', DEV), { 'status.flowOk': false }));
  await assertFails(updateDoc(doc(alice(), 'devices', DEV), { ownerUid: 'bob' }));
});

test('no location field can be stored in settings or the user profile (constraint 3)', async () => {
  await assertFails(updateDoc(doc(alice(), 'devices', DEV), { 'settings.lat': 33.7 }));
  await assertFails(updateDoc(doc(alice(), 'devices', DEV), { location: { lat: 33.7, lon: -84.4 } }));
  await assertSucceeds(setDoc(doc(alice(), 'users', 'alice'), { email: 'a@x.com', tz: 'America/New_York' }));
  await assertFails(setDoc(doc(alice(), 'users', 'alice'), { email: 'a@x.com', address: '1 Main St' }));
});

test('owner can never write doses, and there is no command collection (constraint 1)', async () => {
  await assertFails(setDoc(doc(alice(), 'devices', DEV, 'doses', 'x'), { chem: 'chlorine', ml: 300, manual: true }));
  await assertFails(updateDoc(doc(alice(), 'devices', DEV, 'doses', 'd1'), { ml: 900 }));
  await assertFails(setDoc(doc(alice(), 'devices', DEV, 'commands', 'c'), { type: 'dose', chem: 'chlorine', ml: 300 }));
  await assertFails(setDoc(doc(device(), 'devices', DEV, 'commands', 'c'), { type: 'dose' }));
});

test('device writes status, readings and doses, and reads settings', async () => {
  await assertSucceeds(getDoc(doc(device(), 'devices', DEV)));
  await assertSucceeds(updateDoc(doc(device(), 'devices', DEV), { 'status.flowOk': false }));
  await assertFails(updateDoc(doc(device(), 'devices', DEV), { 'settings.fcTargetPpm': 9 }));
  await assertSucceeds(setDoc(doc(device(), 'devices', DEV, 'readings', '1'), { sampleTs: 1, fc: 2, ph: 7.5, tempF: 82, flowOk: true }));
  await assertFails(setDoc(doc(device(), 'devices', DEV, 'readings', '2'), { sampleTs: 2, fc: 2, lat: 33.7 }));
  await assertSucceeds(setDoc(doc(device(), 'devices', DEV, 'doses', 'd2'), { chem: 'acid', ml: 380, status: 'done', manual: false }));
  await assertFails(setDoc(doc(env.authenticatedContext('x', { deviceId: 'other' }).firestore(), 'devices', DEV, 'readings', '3'), { sampleTs: 3 }));
});

test('owner logs tests and marks alerts seen, but cannot edit alert content', async () => {
  await assertSucceeds(setDoc(doc(alice(), 'devices', DEV, 'tests', 't1'), {
    ts: 1, kind: 'fc', value: 2.1, method: 'dpd', sensorValueAtTest: 2.0, delta: 0.1, calibrated: false,
  }));
  await assertSucceeds(updateDoc(doc(alice(), 'devices', DEV, 'alerts', 'a1'), { seen: true }));
  await assertFails(updateDoc(doc(alice(), 'devices', DEV, 'alerts', 'a1'), { resolvedTs: 5 }));
});

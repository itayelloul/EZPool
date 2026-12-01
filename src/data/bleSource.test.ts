/**
 * The Bluetooth build end to end, with a fake HM-10 that answers like ez_pool_final.ino: firmware lines in,
 * Device / Reading / Dose / Alert out, owner writes back as firmware commands.
 */
import { BLE_STORAGE_KEY, createBleController } from '../net/bleController';
import { fakeFirmware } from '../net/fakeFirmware';
import { createBleLocalDevice } from '../net/bleLocal';
import { LocalUnreachable } from '../net/local';
import { BLE_DEVICE_ID, createBleSource, toFirmware } from './bleSource';
import type { Alert, Device, Dose, Reading } from './types';

const memory = () => {
  const m = new Map<string, string>();
  return { m, getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => { m.set(k, v); } };
};
const tick = () => new Promise(r => setTimeout(r, 0));
const controllers: { dispose(): void }[] = [];
afterEach(() => { controllers.splice(0).forEach(c => c.dispose()); });

async function setup(opts: Parameters<typeof fakeFirmware>[0] = {}) {
  const link = fakeFirmware(opts);
  const storage = memory();
  const ctl = createBleController({ link, storage, saved: null, persistDelayMs: 0 });
  controllers.push(ctl);
  await ctl.connect();
  await tick(); await tick();
  const source = createBleSource(ctl);
  const last = <T,>(subscribe: (cb: (v: T) => void) => () => void) => {
    let v: T | undefined; subscribe(x => { v = x; }); return () => v as T;
  };
  return { link, storage, ctl, source, last };
}

test('connecting asks for the settings and the screens see the firmware values', async () => {
  const { link, source, last } = await setup();
  expect(link.sent).toContain('GET\n');
  const device = last<Device | null>(cb => source.watchDevice(BLE_DEVICE_ID, cb));
  await tick();
  expect(device()!.settings).toMatchObject({ poolGal: 10, clPct: 8.25, acidPct: 5, fcTargetPpm: 2, phTargetLow: 7.2, phTargetHigh: 7.8 });
  expect(device()!.status).toMatchObject({ settingsOnDevice: true, dosingState: 'running' });
});

test('readings, doses and alerts arrive as the app types, including a missing sensor', async () => {
  const { link, source, last } = await setup();
  const latest = last<Reading | null>(cb => source.watchLatestReading(BLE_DEVICE_ID, cb));
  const doses = last<Dose[]>(cb => source.watchDoses(BLE_DEVICE_ID, { filter: 'all', limit: 10 }, cb));
  const alerts = last<Alert[]>(cb => source.watchAlerts(BLE_DEVICE_ID, cb));
  link.say('DATA,1.10,7.95,NA');
  link.say('DOSE,ACID,12.3,3.7');
  link.say('ALERT,ACID_LOCKOUT');
  await tick();
  expect(latest()).toMatchObject({ fc: 1.1, ph: 7.95, tempF: null });
  expect(doses()[0]).toMatchObject({ chem: 'acid', ml: 12.3, status: 'done', reason: 'ph_high_correction', phBefore: 7.95 });
  const keys = alerts().map(a => a.key).sort();
  expect(keys).toEqual(['dose_no_response', 'sensor_fault_temp']);
  expect(alerts().find(a => a.key === 'dose_no_response')!.severity).toBe('safety');
});

test('settings and pause go to the firmware and wait for its answer', async () => {
  const { link, source, last } = await setup();
  await source.updateSettings(BLE_DEVICE_ID, { fcTargetPpm: 3, surface: 'vinyl' });
  expect(link.sent).toContain('SET,10,8.25,5,2.5,3.5,7.2,7.8\n');
  await source.updateSettings(BLE_DEVICE_ID, { pausedDosing: true });
  expect(link.sent).toContain('STOP\n');
  const device = last<Device | null>(cb => source.watchDevice(BLE_DEVICE_ID, cb));
  await tick();
  expect(device()!.settings).toMatchObject({ fcTargetPpm: 3, surface: 'vinyl', pausedDosing: true });
  expect(device()!.status.dosingState).toBe('paused');
});

test('a refusal or a dropped link is reported, not silently saved', async () => {
  const { link, source } = await setup();
  await expect(source.updateSettings(BLE_DEVICE_ID, { fcTargetPpm: 10 })).rejects.toThrow(/chlorine target/);
  link.drop();
  await expect(source.updateSettings(BLE_DEVICE_ID, { poolGal: 20 })).rejects.toThrow(/Not connected/);
  // Phone-only settings still save while disconnected.
  await expect(source.updateSettings(BLE_DEVICE_ID, { surface: 'pebble' })).resolves.toBeUndefined();
});

test('a controller with no settings is shown as blocked until Setup sends them', async () => {
  const { link, source, last } = await setup({ settings: null });
  const device = last<Device | null>(cb => source.watchDevice(BLE_DEVICE_ID, cb));
  await tick();
  expect(device()!.status).toMatchObject({ settingsOnDevice: false, dosingState: 'blocked' });
  await source.updateSettings(BLE_DEVICE_ID, device()!.settings);
  expect(link.sent.some(s => s.startsWith('SET,'))).toBe(true);
  await tick();
  expect(device()!.status).toMatchObject({ settingsOnDevice: true, dosingState: 'running' });
});

test('everything is saved on the phone and comes back on the next launch', async () => {
  const { link, storage, ctl, source } = await setup();
  link.say('DATA,2.00,7.50,80.0');
  await source.markRefilled(BLE_DEVICE_ID, 'chlorine');
  await ctl.flush();
  const saved = storage.m.get(BLE_STORAGE_KEY)!;
  const again = createBleController({ link: fakeFirmware(), storage, saved });
  controllers.push(again);
  expect(again.store.state.latest).toMatchObject({ fc: 2, ph: 7.5 });
  expect(again.store.state.link).toBe('disconnected');
  expect(again.phone.module).toEqual({ id: 'AA:BB', name: 'HMSoft' });
});

test('local device: calibration pauses dosing, captures both buffers and resumes', async () => {
  const { link, ctl } = await setup();
  const local = createBleLocalDevice(ctl, () => 5000);
  expect((await local.calPh({ step: 'enter' })).accepted).toBe(true);
  expect(link.sent).toContain('STOP\n');
  const seven = await local.calPh({ step: 'buffer7', capture: true });
  expect(seven).toMatchObject({ accepted: true, v7: 1503.2 });
  expect(seven.message).toMatch(/still moving/);
  expect(await local.calPh({ step: 'buffer4', capture: true })).toMatchObject({ accepted: true, v4: 2030 });
  expect(await local.calPh({ step: 'save' })).toMatchObject({ accepted: true, v7: 1503.2, v4: 2030 });
  expect(link.sent.filter(s => s === 'START\n').length).toBe(1);
  expect(ctl.phone.lastCalibrationPh).toBe(5000);
});

test('local device: manual dose goes through MDOSE and the controller has the final say', async () => {
  const { link, ctl, source, last } = await setup();
  const local = createBleLocalDevice(ctl);
  const doses = last<Dose[]>(cb => source.watchDoses(BLE_DEVICE_ID, { filter: 'all', limit: 10 }, cb));
  expect(await local.dose({ chem: 'chlorine', ml: 1 })).toMatchObject({ accepted: true, message: expect.stringMatching(/1\.0 mL of chlorine/) });
  expect(link.sent).toContain('MDOSE,CL,1\n');
  await tick();
  expect(doses()[0]).toMatchObject({ chem: 'chlorine', ml: 1, manual: true, reason: 'manual_owner' });
  expect(await local.dose({ chem: 'chlorine', ml: 4 })).toEqual({ accepted: false, reasons: ['cl_too_high'] });
});

test('local device: chlorine calibration from a test result, and removing it', async () => {
  const { link, ctl, source, last } = await setup();
  const local = createBleLocalDevice(ctl, () => 7000);
  const device = last<Device | null>(cb => source.watchDevice(BLE_DEVICE_ID, cb));
  expect(await local.calFc({ mode: 'onepoint', test: 2 })).toMatchObject({ accepted: true, o: 0.5 });
  expect(link.sent).toContain('CALCL,2\n');
  await tick();
  expect(device()!.status).toMatchObject({ lastCalibrationFc: 7000, fcOffsetPpm: 0.5 });
  expect(await local.calFc({ mode: 'onepoint', test: 5 })).toEqual({ accepted: false, reasons: ['too_far'] });
  expect(await local.resetFc()).toMatchObject({ accepted: true });
  expect(link.sent).toContain('CLRESET\n');
  expect(ctl.phone.fcOffsetPpm).toBe(0);
  expect(await local.calPh({ step: 'onepoint', test: 7.4 })).toEqual({ accepted: false, reasons: ['firmware_ph_needs_buffers'] });
});

test('local device: priming runs; everything is unreachable when the link is down', async () => {
  const { link, ctl } = await setup();
  const local = createBleLocalDevice(ctl);
  expect(await local.prime('acid', 6)).toMatchObject({ accepted: true });
  expect(link.sent).toContain('PRIME,ACID,6\n');
  link.drop();
  await expect(local.status()).rejects.toBeInstanceOf(LocalUnreachable);
  await expect(local.prime('acid', 6)).rejects.toBeInstanceOf(LocalUnreachable);
  await expect(local.dose({ chem: 'acid', ml: 1 })).rejects.toBeInstanceOf(LocalUnreachable);
  await expect(local.calFc({ mode: 'onepoint', test: 2 })).rejects.toBeInstanceOf(LocalUnreachable);
});

test('toFirmware turns the app target into the firmware band', () => {
  expect(toFirmware({
    poolGal: 15000, surface: 'plaster', fcTargetPpm: 2, phTargetLow: 7.2, phTargetHigh: 7.8, dailyChlorineLimitMl: 1,
    pausedDosing: false, updatedAt: 0, clPct: 12.5, acidPct: 31.45,
  })).toEqual({ poolGal: 15000, clPct: 12.5, acidPct: 31.45, clMin: 1.5, clMax: 2.5, phMin: 7.2, phMax: 7.8 });
});

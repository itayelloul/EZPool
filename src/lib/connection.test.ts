import { MIN } from './formulas';
import { describeConnection } from './connection';

const base = { phoneOnline: true, fromCache: false, nowMs: 100 * MIN, lastSeenMs: 95 * MIN, flowOk: true };

test('connected when live and recent', () => {
  expect(describeConnection(base)).toMatchObject({ state: 'online', live: true, banner: null });
});

test('phone offline wins over device state and says dosing continues', () => {
  const v = describeConnection({ ...base, phoneOnline: false, lastSeenMs: 0 });
  expect(v.state).toBe('phone-offline');
  expect(v.live).toBe(false);
  expect(v.banner).toMatch(/Dosing continues on the device/);
});

test('cached data is never shown as live', () => {
  expect(describeConnection({ ...base, fromCache: true })).toMatchObject({ state: 'connecting', live: false });
});

test('device quiet: delayed after 30 min, offline after 60, both say dosing continues', () => {
  const delayed = describeConnection({ ...base, lastSeenMs: 60 * MIN });
  expect(delayed).toMatchObject({ state: 'delayed', live: false });
  expect(delayed.banner).toMatch(/40 min ago.*Dosing continues on the device/);
  const offline = describeConnection({ ...base, lastSeenMs: 10 * MIN });
  expect(offline).toMatchObject({ state: 'offline', tone: 'bad', live: false });
  expect(offline.banner).toMatch(/Dosing continues on the device/);
});

test('no flow is live but explained', () => {
  expect(describeConnection({ ...base, flowOk: false })).toMatchObject({ state: 'paused-no-flow', live: true });
});

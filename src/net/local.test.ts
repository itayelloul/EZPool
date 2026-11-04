import { createHmac } from 'crypto';
import { HOUR } from '../lib/formulas';
import { createMockSource } from '../data/mock/mockSource';
import { LocalUnreachable, createHomeNetworkChecker, createHttpLocalDevice, type LocalDevice } from './local';
import { createMockLocalDevice } from './mockLocal';

describe('HTTP client', () => {
  test('signs time, method, path and body with the device secret', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return { status: 200, json: async () => ({ accepted: true }) };
    }) as unknown as typeof fetch;
    const dev = createHttpLocalDevice({ lanIp: '192.168.1.42', secret: async () => 'k', fetchImpl, now: () => 1000 });
    expect(await dev.dose({ chem: 'chlorine', ml: 300 })).toEqual({ accepted: true, reasons: [] });
    const { url, init } = calls[0];
    expect(url).toBe('http://192.168.1.42/api/dose');
    const h = init.headers as Record<string, string>;
    expect(h['X-EZ-Ts']).toBe('1000');
    expect(h['X-EZ-Sig']).toBe(createHmac('sha256', 'k').update('1000\nPOST /api/dose\n{"chem":"chlorine","ml":300}').digest('hex'));
  });

  test('401 becomes a bad_signature refusal; network failure is LocalUnreachable', async () => {
    const unauthorized = (async () => ({ status: 401, json: async () => ({}) })) as unknown as typeof fetch;
    const dev = createHttpLocalDevice({ lanIp: 'x', secret: async () => 'k', fetchImpl: unauthorized });
    expect((await dev.calPh({ step: 'enter' })).reasons).toEqual(['bad_signature']);
    const down = (async () => { throw new TypeError('Network request failed'); }) as unknown as typeof fetch;
    await expect(createHttpLocalDevice({ lanIp: 'x', secret: async () => 'k', fetchImpl: down }).status())
      .rejects.toBeInstanceOf(LocalUnreachable);
  });
});

test('home check: needs Wi-Fi and an answer, cached for 10 s', async () => {
  let t = 0;
  let up = true;
  const status = jest.fn(async () => { if (!up) throw new LocalUnreachable(); return {} as never; });
  const dev = { status } as unknown as LocalDevice;
  const check = createHomeNetworkChecker(() => t);
  expect(await check(false, dev, 'a')).toBe(false);
  expect(await check(true, dev, 'a')).toBe(true);
  up = false;
  t = 5000;
  expect(await check(true, dev, 'a')).toBe(true); // cached
  t = 11_000;
  expect(await check(true, dev, 'a')).toBe(false);
  expect(status).toHaveBeenCalledTimes(2);
});

describe('mock controller enforces the device rules', () => {
  const NOW = new Date(2026, 10, 3, 19, 40).getTime();
  let clock = NOW;
  const setup = () => {
    const source = createMockSource('demo-device', { nowMs: NOW, tick: false });
    const dev = createMockLocalDevice(source, { now: () => clock });
    return { source, dev };
  };
  beforeEach(() => { jest.useFakeTimers({ now: NOW }); clock = NOW; });
  afterEach(() => jest.useRealTimers());
  const run = async <T>(p: Promise<T>) => { await jest.advanceTimersByTimeAsync(200); return p; };

  test('accepts a safe manual chlorine dose and logs it as manual', async () => {
    const { source, dev } = setup();
    source.db.doses = source.db.doses.filter(d => NOW - d.ts > HOUR); // no recent acid
    const r = await run(dev.dose({ chem: 'chlorine', ml: 200 }));
    expect(r.accepted).toBe(true);
    expect(source.db.doses[source.db.doses.length - 1]).toMatchObject({ manual: true, reason: 'manual_owner', ml: 200 });
  });

  test('refuses when paused, without flow, near the 10 ppm limit, or away', async () => {
    const { source, dev } = setup();
    source.db.device.settings.pausedDosing = true;
    source.db.device.status.flowOk = false;
    source.db.readings[source.db.readings.length - 1].fc = 9.8;
    const r = await run(dev.dose({ chem: 'chlorine', ml: 300 }));
    expect(r.accepted).toBe(false);
    expect(r.reasons).toEqual(expect.arrayContaining(['skipped_paused', 'skipped_no_flow', 'skipped_would_exceed_fc_10']));
    dev.setReachable(false);
    const away = expect(dev.status()).rejects.toBeInstanceOf(LocalUnreachable);
    await jest.advanceTimersByTimeAsync(200);
    await away;
  });

  test('pH calibration: capture only once settled in the right buffer, then save', async () => {
    const { source, dev } = setup();
    await run(dev.calPh({ step: 'enter' }));
    await run(dev.calPh({ step: 'buffer7' }));
    expect((await run(dev.calPh({ step: 'buffer7', capture: true }))).reasons).toEqual(
      [expect.stringMatching(/not_stable|buffer_mismatch/)]);
    clock += 7000;
    const c7 = await run(dev.calPh({ step: 'buffer7', capture: true }));
    expect(c7.accepted).toBe(true);
    await run(dev.calPh({ step: 'buffer4' }));
    clock += 7000;
    expect((await run(dev.calPh({ step: 'buffer4', capture: true }))).accepted).toBe(true);
    const saved = await run(dev.calPh({ step: 'save' }));
    expect(saved).toMatchObject({ accepted: true, v7: expect.any(Number), v4: expect.any(Number) });
    expect(source.db.device.status.lastCalibrationPh).toBe(clock);
  });
});

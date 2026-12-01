import { HOUR } from '../lib/formulas';
import { createMockSource } from '../data/mock/mockSource';
import { LocalUnreachable, refusalText } from './local';
import { createMockLocalDevice } from './mockLocal';

test('every Bluetooth firmware refusal has plain-language text', () => {
  const firmware = ['no_settings', 'paused', 'locked_out', 'pump_busy', 'mixing', 'cl_sensor', 'ph_sensor', 'cl_too_high',
    'ph_too_low', 'ml_range', 'test_range', 'too_far', 'pump_running', 'too_close_to_other_point', 'sec_0_to_30'];
  for (const r of firmware) expect([r, refusalText(r)]).not.toEqual([r, `The device said: ${r}.`]);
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

import NetInfo from '@react-native-community/netinfo';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Alert as RNAlert } from 'react-native';
import type { ReactNode } from 'react';
import { createCachedSource, loadSnapshot, type KeyValueStore } from './data/cache';
import { DataProvider } from './data/DataProvider';
import { MOCK_UID } from './data/mock/generate';
import { createMockSource } from './data/mock/mockSource';
import AlertsScreen from './app/(tabs)/alerts';
import DoseLogScreen from './app/(tabs)/dose-log';
import HomeScreen from './app/(tabs)/index';
import TrendsScreen from './app/(tabs)/trends';
import AddTestScreen from './app/add-test';
import CalibrationScreen from './app/calibration';
import SetupScreen from './app/setup';
import SupplyScreen from './app/supply';
import { createMockLocalDevice } from './net/mockLocal';
import { router } from 'expo-router';

jest.mock('expo-router', () => {
  const { Text: MockText } = jest.requireActual('react-native');
  return {
    Link: ({ children }: { children: ReactNode }) => <MockText>{children}</MockText>,
    router: { push: jest.fn(), navigate: jest.fn(), back: jest.fn() },
  };
});

const NOW = new Date(2026, 10, 3, 19, 40).getTime();

async function renderWithMock(ui: ReactNode) {
  const source = createMockSource('demo-device', { nowMs: NOW, tick: false });
  const mockLocal = createMockLocalDevice(source, { latencyMs: 0 });
  const utils = await render(<DataProvider value={{ source, deviceId: 'demo-device', uid: MOCK_UID, mockLocal }}>{ui}</DataProvider>);
  return { source, mockLocal, ...utils };
}

const memoryStore = (): KeyValueStore => {
  const data = new Map<string, string>();
  return { getItem: async k => data.get(k) ?? null, setItem: async (k, v) => { data.set(k, v); } };
};

beforeEach(() => { jest.useFakeTimers({ now: NOW + 2 * 60_000 }); });
afterEach(() => { jest.useRealTimers(); });

const flush = () => act(() => { jest.advanceTimersByTime(10); });

test('Home shows the latest reading, tanks, last dose and connection', async () => {
  const { source } = await renderWithMock(<HomeScreen />);
  await flush();
  const db = (source as ReturnType<typeof createMockSource>).db;
  const last = db.readings[db.readings.length - 1];
  expect(screen.getByLabelText(new RegExp(`^Free chlorine ${last.fc.toFixed(1)} ppm`))).toBeTruthy();
  expect(screen.getByLabelText(new RegExp(`^pH ${last.ph.toFixed(1)}`))).toBeTruthy();
  expect(screen.getByText('Last dose')).toBeTruthy();
  expect(screen.getByText('Connected')).toBeTruthy();
  expect(screen.getByText(/Next check in \d+:\d\d/)).toBeTruthy();
  // The active drift alert is the top banner.
  expect(screen.getByText('Possible chlorine sensor drift')).toBeTruthy();
});

test('Home says dosing continues on the device when it goes quiet', async () => {
  await renderWithMock(<HomeScreen />);
  await flush();
  await act(() => { jest.setSystemTime(NOW + 90 * 60_000); jest.advanceTimersByTime(1000); });
  expect(screen.getByText('Device offline')).toBeTruthy();
  expect(screen.getByText(/haven't heard from the device.*Dosing continues on the device/)).toBeTruthy();
  expect(screen.getByText('Water (last known)')).toBeTruthy();
});

test('Home with the phone offline shows saved data, its age, and that dosing continues', async () => {
  (NetInfo.useNetInfo as jest.Mock).mockReturnValue({ type: 'none', isConnected: false, isInternetReachable: false });
  try {
    await renderWithMock(<HomeScreen />);
    await flush();
    expect(screen.getByText("You're offline")).toBeTruthy();
    expect(screen.getByText(/phone is offline.*Dosing continues on the device/)).toBeTruthy();
    expect(screen.getByText(/^as of .* \(\d+ min ago\)$/)).toBeTruthy();
    expect(screen.getByText('Next check: unknown while disconnected')).toBeTruthy();
  } finally {
    (NetInfo.useNetInfo as jest.Mock).mockReturnValue({ type: 'wifi', isConnected: true, isInternetReachable: true });
  }
});

test('Home opens from the saved snapshot before live data and never labels it live', async () => {
  const store = memoryStore();
  // Session 1 saves a snapshot.
  const s1 = createCachedSource(createMockSource('demo-device', { nowMs: NOW, tick: false }), 'demo-device', store, null);
  const u = [s1.watchDevice('demo-device', () => {}), s1.watchLatestReading('demo-device', () => {})];
  await act(() => { jest.advanceTimersByTime(10); });
  await s1.flush(); u.forEach(f => f());
  // Session 2: the live source is unreachable (answers only from its own cache, like Firestore offline).
  const inner = createMockSource('demo-device', { nowMs: NOW, tick: false });
  inner.setOnline(false);
  const source = createCachedSource(inner, 'demo-device', store, await loadSnapshot(store, 'demo-device'));
  await render(<DataProvider value={{ source, deviceId: 'demo-device', uid: MOCK_UID }}><HomeScreen /></DataProvider>);
  expect(screen.getByText('Water (last known)')).toBeTruthy();
  await flush();
  expect(screen.getByText('Connecting…')).toBeTruthy();
  expect(screen.getByText('Water (last known)')).toBeTruthy();
});

test('pausing while offline shows waiting to sync', async () => {
  const { source } = await renderWithMock(<HomeScreen />);
  await flush();
  await act(() => { (source as ReturnType<typeof createMockSource>).setOnline(false); });
  const spy = jest.spyOn(RNAlert, 'alert').mockImplementation((_t, _m, buttons) => { buttons?.[1].onPress?.(); });
  await fireEvent.press(screen.getByRole('button', { name: 'Pause dosing' }));
  await flush();
  expect(screen.getByText(/Waiting to sync/)).toBeTruthy();
  expect(screen.getByText(/Dosing is paused/)).toBeTruthy();
  spy.mockRestore();
});

test('Dose log explains doses and filters skipped ones', async () => {
  await renderWithMock(<DoseLogScreen />);
  await flush();
  expect(screen.getAllByText(/^Added \d+ mL of (chlorine|acid)\./).length).toBeGreaterThan(0);
  await fireEvent.press(screen.getByRole('tab', { name: 'Skipped' }));
  await flush();
  expect(screen.queryAllByText(/^Added/)).toHaveLength(0);
  expect(screen.getAllByText(/^Skipped (chlorine|acid)\./).length).toBeGreaterThan(0);
});

test('Alerts splits active and history', async () => {
  await renderWithMock(<AlertsScreen />);
  await flush();
  expect(screen.getByText('Possible chlorine sensor drift')).toBeTruthy();
  expect(screen.queryByText('No water flow')).toBeNull();
  await fireEvent.press(screen.getByRole('tab', { name: 'History' }));
  expect(screen.getByText('No water flow')).toBeTruthy();
  expect(screen.getByText('Chlorine dropped overnight')).toBeTruthy();
});

test('Alerts marks new alerts seen and saves notification settings', async () => {
  const { source } = await renderWithMock(<AlertsScreen />);
  await flush();
  const db = (source as ReturnType<typeof createMockSource>).db;
  expect(screen.getByText('New')).toBeTruthy();
  expect(db.alerts.find(a => a.key === 'sensor_drift_fc')!.seen).toBe(true);
  expect(screen.getByText(/Safety alerts always send/)).toBeTruthy();
  await fireEvent(screen.getByLabelText('Email'), 'valueChange', true);
  await fireEvent.press(screen.getByLabelText('From later'));
  await flush();
  expect(db.user.notifyEmail).toBe(true);
  expect(db.user.quietStartMin).toBe(22 * 60 + 30);
});

test('Trends shows time in range, chart summaries, ranges and monthly totals', async () => {
  await renderWithMock(<TrendsScreen />);
  await flush();
  expect(screen.getByText(/^In range \d+% of the time$/)).toBeTruthy();
  expect(screen.getByLabelText(/^Free chlorine over the last 24 hours: latest \d\.\d ppm, low .*target 1\.5 ppm to 2\.5 ppm\.$/)).toBeTruthy();
  expect(screen.getByLabelText(/^pH over the last 24 hours/)).toBeTruthy();
  expect(screen.getByLabelText(/^Water temperature over the last 24 hours: latest \d+ °F/)).toBeTruthy();
  expect(screen.getAllByText('▼ chlorine dose', { includeHiddenElements: true }).length).toBeGreaterThan(0);
  expect(screen.getByLabelText(/^This month: chlorine \d+\.\d gallons/)).toBeTruthy();
  await fireEvent.press(screen.getByRole('tab', { name: '1 year' }));
  await flush();
  expect(screen.getAllByText('Daily averages. Gaps are days with no readings.')).toHaveLength(3);
  expect(screen.getByLabelText(/^Free chlorine over the last 1 year/)).toBeTruthy();
});

test('acceptance 9: refill resets days left; a tripped low switch forces 3 days or fewer', async () => {
  const { source } = await renderWithMock(<SupplyScreen />);
  await flush();
  const mock = source as ReturnType<typeof createMockSource>;
  const before = mock.db.device.supply.chlorine.pumpedSinceRefillMl;
  expect(before).toBeGreaterThan(0);
  const spy = jest.spyOn(RNAlert, 'alert').mockImplementation((_t, msg, buttons) => {
    expect(msg).toMatch(/Never mix chlorine and acid/);
    buttons?.[1].onPress?.();
  });
  await fireEvent.press(screen.getByRole('button', { name: 'I refilled the chlorine tank' }));
  await flush();
  expect(mock.db.device.supply.chlorine.pumpedSinceRefillMl).toBe(0);
  spy.mockRestore();

  await act(async () => { mock.db.device.status.chlorineLow = true; await mock.updateSettings('demo-device', {}); });
  await flush();
  expect(screen.getByText('Low (switch tripped)')).toBeTruthy();
  const days = screen.getByLabelText(/^Chlorine tank, Low \(switch tripped\), /);
  expect(days.props.accessibilityLabel).toMatch(/(About [0-3] days left|Less than 1 day left)/);
});

test('Supply offers to pause dosing before a refill', async () => {
  const { source } = await renderWithMock(<SupplyScreen />);
  await flush();
  await fireEvent.press(screen.getByRole('button', { name: 'Pause dosing now' }));
  await flush();
  expect((source as ReturnType<typeof createMockSource>).db.device.settings.pausedDosing).toBe(true);
  expect(screen.getByText(/Dosing is paused/)).toBeTruthy();
});

/** Lets the mock controller's simulated network latency elapse. */
test('Home asks for a pH calibration when the last one is over a month old, and not before', async () => {
  const { source } = await renderWithMock(<HomeScreen />);
  await flush();
  expect(screen.queryByText('Calibrate the pH probe')).toBeNull(); // mock calibrated 18 days ago
  await act(() => {
    (source as ReturnType<typeof createMockSource>).deviceUpdate(m => { m.device.status.lastCalibrationPh = NOW - 40 * 86_400_000; });
  });
  expect(screen.getByText('Calibrate the pH probe')).toBeTruthy();
  expect(screen.getByText(/last calibrated over a month ago/)).toBeTruthy();
});

const settle = () => act(async () => { await jest.advanceTimersByTimeAsync(400); });
/** Press, then let state updates from the controller's answer land. */
async function pressAndSettle(el: Parameters<typeof fireEvent.press>[0]) {
  await fireEvent.press(el);
  await settle();
}

test('Add Test: a second drift miss this week recommends recalibrating, and the device matches the test', async () => {
  const { source, mockLocal } = await renderWithMock(<AddTestScreen />);
  await settle();
  const db = (source as ReturnType<typeof createMockSource>).db;
  const sensor = db.readings[db.readings.length - 1].fc;
  const matchTest = jest.spyOn(mockLocal, 'matchTest');
  // The mock already has one drifting chlorine test from yesterday, so this is the second miss.
  await fireEvent.changeText(screen.getByLabelText('Result (ppm)'), (sensor + 0.8).toFixed(1));
  await settle();
  expect(screen.getByText('Outside tolerance (±0.5 ppm)')).toBeTruthy();
  expect(screen.getByText(/disagreed with the chlorine sensor twice this week/)).toBeTruthy();
  expect(screen.getByText('Recalibration recommended')).toBeTruthy();
  expect(screen.getByLabelText('Calibrate sensor to this result').props.value).toBe(true); // pre-selected
  const before = db.tests.length;
  await pressAndSettle(screen.getByRole('button', { name: 'Save test' }));
  expect(db.tests).toHaveLength(before + 1);
  expect(db.tests[db.tests.length - 1]).toMatchObject({ kind: 'fc', method: 'dpd', calibrated: true, sensorValueAtTest: expect.any(Number) });
  expect(db.device.status.lastCalibrationFc).toBeDefined();
  // The app sends the test as measured; the device works out its own correction.
  expect(matchTest).toHaveBeenCalledWith(expect.objectContaining({
    kind: 'fc', test: Number((sensor + 0.8).toFixed(1)), sensorAtTest: expect.any(Number), method: 'dpd',
  }));
  expect(router.back).toHaveBeenCalled();
});

test('Add Test: a single small miss asks for a retest and does not pre-select calibration', async () => {
  const { source } = await renderWithMock(<AddTestScreen />);
  await settle();
  const db = (source as ReturnType<typeof createMockSource>).db;
  await act(() => { (source as ReturnType<typeof createMockSource>).deviceUpdate(m => { m.tests = []; }); }); // no earlier misses
  const sensor = db.readings[db.readings.length - 1].fc;
  await fireEvent.changeText(screen.getByLabelText('Result (ppm)'), (sensor + 0.7).toFixed(1));
  await settle();
  expect(screen.getByText(/Retest with a fresh sample/)).toBeTruthy();
  expect(screen.queryByText('Recalibration recommended')).toBeNull();
  expect(screen.getByLabelText('Calibrate sensor to this result').props.value).toBe(false);
});

test('Add Test rejects out-of-range values', async () => {
  await renderWithMock(<AddTestScreen />);
  await settle();
  await fireEvent.press(screen.getByRole('radio', { name: 'pH' }));
  await fireEvent.changeText(screen.getByLabelText('Result'), '9.2');
  expect(screen.getByText('pH must be between 6.5 and 8.5.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Save test' }).props.accessibilityState.disabled).toBe(true);
});

test('Setup validates settings and saves them', async () => {
  const { source } = await renderWithMock(<SetupScreen />);
  await settle();
  const db = (source as ReturnType<typeof createMockSource>).db;
  await fireEvent.changeText(screen.getByLabelText('Chlorine target (ppm)'), '4');
  expect(screen.getByText('Chlorine target must be 1 to 3 ppm.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Save settings' }).props.accessibilityState.disabled).toBe(true);
  await fireEvent.changeText(screen.getByLabelText('Chlorine target (ppm)'), '2.5');
  await fireEvent.changeText(screen.getByLabelText('Pool volume (gallons)'), '22000');
  expect(screen.getByText(/designed for 5,000 to 20,000 gallons/)).toBeTruthy();
  expect(screen.getByText('Applied on the device')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Save settings' }));
  await settle();
  expect(db.device.settings).toMatchObject({ fcTargetPpm: 2.5, poolGal: 22000, rev: 2 });
  // The specs go to the device through settings; Setup shows when the device has stored them.
  expect(screen.getByText('Sent, waiting for the device')).toBeTruthy();
  await act(async () => { await jest.advanceTimersByTimeAsync(2000); });
  expect(db.device.status.settingsRevApplied).toBe(2);
  expect(screen.getByText('Applied on the device')).toBeTruthy();
});

test('acceptance 5: manual dose works at home and is disabled away; the device has the final say', async () => {
  const { source, mockLocal } = await renderWithMock(<SetupScreen />);
  await settle();
  await settle(); // the manual dose card subscribes once settings have loaded
  const db = (source as ReturnType<typeof createMockSource>).db;
  await fireEvent.changeText(screen.getByLabelText('Amount (mL)'), '100');
  expect(screen.queryByText(/ppm chlorine once mixed/)).toBeNull(); // no app-side dose math: the device decides
  expect(screen.getByText('3.4 fl oz.')).toBeTruthy();
  await pressAndSettle(screen.getByRole('button', { name: 'Dose chlorine' }));
  expect(screen.getByText('Dosing 100 mL of chlorine.')).toBeTruthy();
  expect(db.doses[db.doses.length - 1]).toMatchObject({ manual: true, ml: 100 });

  await fireEvent(screen.getByLabelText('Simulate away from home'), 'valueChange', true);
  await settle();
  expect(mockLocal.reachable).toBe(false);
  expect(screen.getAllByText('Only on your home Wi-Fi').length).toBeGreaterThan(0);
  await fireEvent.changeText(screen.getByLabelText('Amount (mL)'), '100');
  expect(screen.getByRole('button', { name: 'Dose chlorine' }).props.accessibilityState.disabled).toBe(true);
  // Pausing still works away from home.
  await fireEvent(screen.getByLabelText('Pause dosing'), 'valueChange', true);
  await settle();
  expect(db.device.settings.pausedDosing).toBe(true);
});

test('Calibration walks through the buffers and reports probe health', async () => {
  const { source } = await renderWithMock(<CalibrationScreen />);
  await settle();
  expect(screen.getByText(/of 6 months used/)).toBeTruthy();
  await pressAndSettle(screen.getByRole('button', { name: 'Start' }));
  await pressAndSettle(screen.getByRole('button', { name: 'Probe is rinsed' }));
  expect(screen.getByRole('button', { name: 'Capture pH 7.0' }).props.accessibilityState.disabled).toBe(true);
  await act(async () => { await jest.advanceTimersByTimeAsync(16_000); });
  expect(screen.getByText('Stable. Ready to capture')).toBeTruthy();
  await pressAndSettle(screen.getByRole('button', { name: 'Capture pH 7.0' }));
  await act(async () => { await jest.advanceTimersByTimeAsync(16_000); });
  await pressAndSettle(screen.getByRole('button', { name: 'Capture pH 4.0' }));
  await pressAndSettle(screen.getByRole('button', { name: 'Save calibration' }));
  expect(screen.getByText('Probe healthy')).toBeTruthy();
  expect(screen.getByText(/Probe response is \d+% of ideal/)).toBeTruthy();
  expect((source as ReturnType<typeof createMockSource>).db.device.status.lastCalibrationPh).toBeDefined();
});

describe('load errors and offline on every screen', () => {
  const failing = (keys: string[], message: string) => {
    const inner = createMockSource('demo-device', { nowMs: NOW, tick: false });
    const src = { ...inner } as Record<string, unknown>;
    for (const k of keys) {
      src[k] = (...args: unknown[]) => {
        const onError = args[args.length - 1] as (e: Error) => void;
        const t = setTimeout(() => onError(new Error(message)), 0);
        return () => clearTimeout(t);
      };
    }
    return src as unknown as ReturnType<typeof createMockSource>;
  };

  test('Home: denied access says so and that dosing continues', async () => {
    const source = failing(['watchDevice', 'watchLatestReading'], 'permission-denied: Missing or insufficient permissions.');
    await render(<DataProvider value={{ source, deviceId: 'demo-device', uid: MOCK_UID }}><HomeScreen /></DataProvider>);
    await flush();
    expect(screen.getByText(/This account can't see your pool.*Dosing continues on the device/)).toBeTruthy();
  });

  test('Dose log: an error after data keeps the data and says it could not update', async () => {
    const inner = createMockSource('demo-device', { nowMs: NOW, tick: false });
    let fail: ((e: Error) => void) | undefined;
    const source = { ...inner, watchDoses: (id: string, q: never, cb: never, onError: (e: Error) => void) => {
      fail = onError; return inner.watchDoses(id, q, cb);
    } };
    await render(<DataProvider value={{ source, deviceId: 'demo-device', uid: MOCK_UID }}><DoseLogScreen /></DataProvider>);
    await flush();
    await act(() => { fail!(new Error('unavailable')); });
    expect(screen.getByText(/Couldn't update the dose log. Showing the last data we have/)).toBeTruthy();
    expect(screen.getAllByText(/^Added \d+ mL/).length).toBeGreaterThan(0);
  });

  test('Dose log offline shows the saved-data banner', async () => {
    (NetInfo.useNetInfo as jest.Mock).mockReturnValue({ type: 'none', isConnected: false, isInternetReachable: false });
    try {
      await renderWithMock(<DoseLogScreen />);
      await flush();
      expect(screen.getByText(/phone is offline.*Dosing continues on the device/)).toBeTruthy();
    } finally {
      (NetInfo.useNetInfo as jest.Mock).mockReturnValue({ type: 'wifi', isConnected: true, isInternetReachable: true });
    }
  });
});

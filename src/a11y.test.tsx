/**
 * Accessibility and empty-state sweep over every screen (Build Plan Phase 7):
 * every tappable element has a role and a name, every switch and text input has a label, and each screen renders
 * with full mock data and with a brand-new device that has no history.
 */
import { act, render, screen } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { DataProvider } from './data/DataProvider';
import { MOCK_UID } from './data/mock/generate';
import { createMockSource } from './data/mock/mockSource';
import { createMockLocalDevice } from './net/mockLocal';
import AlertsScreen from './app/(tabs)/alerts';
import DoseLogScreen from './app/(tabs)/dose-log';
import HomeScreen from './app/(tabs)/index';
import TrendsScreen from './app/(tabs)/trends';
import AddTestScreen from './app/add-test';
import CalibrationScreen from './app/calibration';
import SetupScreen from './app/setup';
import SupplyScreen from './app/supply';

jest.mock('expo-router', () => {
  const { Text: MockText } = jest.requireActual('react-native');
  return {
    Link: ({ children }: { children: ReactNode }) => <MockText accessibilityRole="link">{children}</MockText>,
    router: { push: jest.fn(), navigate: jest.fn(), back: jest.fn() },
  };
});

const NOW = new Date(2026, 10, 3, 19, 40).getTime();
const SCREENS: [string, () => ReactNode][] = [
  ['Home', () => <HomeScreen />], ['Trends', () => <TrendsScreen />], ['Alerts', () => <AlertsScreen />],
  ['Dose log', () => <DoseLogScreen />], ['Supply', () => <SupplyScreen />], ['Add test', () => <AddTestScreen />],
  ['Calibration', () => <CalibrationScreen />], ['Setup', () => <SetupScreen />],
];

interface Node { type: string; props: Record<string, unknown>; children: (Node | string)[] | null }
const nodes = (tree: unknown): Node[] => {
  const out: Node[] = [];
  const walk = (n: unknown) => {
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (n && typeof n === 'object' && 'type' in n) { out.push(n as Node); ((n as Node).children ?? []).forEach(walk); }
  };
  walk(tree);
  return out;
};
const textOf = (n: Node | string): string => (typeof n === 'string' ? n : (n.children ?? []).map(textOf).join(''));

async function renderScreen(ui: ReactNode, empty: boolean) {
  const source = createMockSource('demo-device', { nowMs: NOW, tick: false, empty });
  const mockLocal = createMockLocalDevice(source, { latencyMs: 0 });
  await render(<DataProvider value={{ source, deviceId: 'demo-device', uid: MOCK_UID, mockLocal }}>{ui}</DataProvider>);
  for (let i = 0; i < 3; i++) await act(async () => { await jest.advanceTimersByTimeAsync(50); });
}

beforeEach(() => { jest.useFakeTimers({ now: NOW + 2 * 60_000 }); });
afterEach(() => { jest.useRealTimers(); });

describe.each([['full data', false], ['new device, no history', true]])('%s', (_label, empty) => {
  test.each(SCREENS)('%s: controls are named and the screen renders', async (_name, ui) => {
    await renderScreen(ui(), empty as boolean);
    const all = nodes(screen.toJSON());
    expect(all.length).toBeGreaterThan(5);
    const problems: string[] = [];
    for (const n of all) {
      const label = (n.props.accessibilityLabel as string | undefined) ?? textOf(n).trim();
      if (typeof n.props.onClick === 'function') {
        if (!n.props.accessibilityRole) problems.push(`tappable without a role: "${label}"`);
        if (!label) problems.push('tappable without a name');
      }
      if (/Switch/.test(n.type) && !n.props.accessibilityLabel) problems.push('switch without a label');
      if (n.type === 'TextInput' && !n.props.accessibilityLabel) problems.push('text input without a label');
    }
    expect(problems).toEqual([]);
  });
});

test('empty states explain what will appear', async () => {
  await renderScreen(<HomeScreen />, true);
  expect(screen.getByText(/No readings yet. The device sends its first reading/)).toBeTruthy();
  await renderScreen(<DoseLogScreen />, true);
  expect(screen.getByText(/No doses yet. Every dose and every skipped dose will be listed here/)).toBeTruthy();
  await renderScreen(<AlertsScreen />, true);
  expect(screen.getByText('No active alerts. Everything looks normal.')).toBeTruthy();
  await renderScreen(<TrendsScreen />, true);
  expect(screen.getAllByText('No readings in the last 24 hours.')).toHaveLength(3);
});

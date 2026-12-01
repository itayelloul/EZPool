import { useCallback, useSyncExternalStore } from 'react';
import { useData } from '../data/DataProvider';
import type { LocalDevice } from '../net/local';
import { useBle } from './useBle';

export type NearbyState = 'connecting' | 'connected' | 'away';

const noSubscription = () => () => {};

/**
 * Whether manual dose and calibration are available (constraint 8): the phone must be connected to the controller over
 * Bluetooth, so it has to be within range and nobody can dose remotely. In the demo, the mock controller's
 * "out of range" switch plays that part. `bluetooth` is true for the real Bluetooth controller.
 */
export function useNearbyController(): {
  state: NearbyState; device: LocalDevice | null; connect?: () => void; bluetooth: boolean;
} {
  const { mockLocal, ble: bleCtx } = useData();
  const ble = useBle();
  const subscribe = useCallback(
    (onChange: () => void) => (mockLocal ? mockLocal.onReachableChange(onChange) : noSubscription()), [mockLocal]);
  const mockReachable = useSyncExternalStore(subscribe, () => mockLocal?.reachable ?? false);

  if (ble && bleCtx) {
    const state: NearbyState = ble.link === 'connected' ? 'connected' : ble.link === 'connecting' ? 'connecting' : 'away';
    return {
      state, device: state === 'connected' ? bleCtx.local : null, bluetooth: true,
      connect: () => { ble.connect().catch(() => undefined); },
    };
  }
  if (mockLocal) return { state: mockReachable ? 'connected' : 'away', device: mockReachable ? mockLocal : null, bluetooth: false };
  return { state: 'away', device: null, bluetooth: false };
}

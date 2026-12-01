import { useCallback, useSyncExternalStore } from 'react';
import { useData } from '../data/DataProvider';
import type { StoreState } from '../net/firmwareStore';

export interface BleView {
  link: StoreState['link'];
  linkError: string | null;
  lastSeenMs: number | null;
  moduleName: string | null;
  connect: () => Promise<void>;
}

const noSubscription = () => () => {};

/** Bluetooth link state for the screens, or null when the app is not the Bluetooth build. */
export function useBle(): BleView | null {
  const { ble } = useData();
  const subscribe = useCallback(
    (onChange: () => void) => (ble ? ble.controller.store.subscribe(onChange) : noSubscription()), [ble]);
  const state = useSyncExternalStore(subscribe, () => ble?.controller.store.state ?? null);
  if (!ble || !state) return null;
  return {
    link: state.link, linkError: state.linkError, lastSeenMs: state.lastSeenMs,
    moduleName: ble.controller.phone.module?.name ?? null,
    connect: () => ble.controller.connect(),
  };
}

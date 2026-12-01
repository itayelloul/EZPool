import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { DATA_SOURCE, DEV_DEVICE_ID } from '../config';
import { createCachedSource, loadSnapshot, type KeyValueStore } from './cache';
import { MOCK_UID } from './mock/generate';
import { createMockSource } from './mock/mockSource';
import type { DataSource } from './source';
import { createMockLocalDevice } from '../net/mockLocal';
import { createBleController, loadBleSave, type BleController, type ControllerLink } from '../net/bleController';
import { createBleLocalDevice, type BleLocalDevice } from '../net/bleLocal';
import { BLE_DEVICE_ID, BLE_UID, createBleSource } from './bleSource';

type MockLocal = ReturnType<typeof createMockLocalDevice>;
/** The Bluetooth build: the controller connection and its LocalDevice (manual dose, calibration, priming). */
export interface BleContext { controller: BleController; local: BleLocalDevice }
/** mockLocal stands in for the Bluetooth controller in mock mode; ble is the real one. With neither (the cloud build)
 *  manual dose and calibration are unavailable. */
export interface DataContextValue { source: DataSource; deviceId: string; uid: string; mockLocal?: MockLocal; ble?: BleContext }

const DataContext = createContext<DataContextValue | null>(null);

async function createSource(store: KeyValueStore): Promise<DataContextValue & { dispose?: () => void }> {
  if (DATA_SOURCE === 'ble') {
    // Loaded only here so web, Expo Go and tests never import the native BLE library.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Hm10Link } = require('../net/bleLink') as typeof import('../net/bleLink');
    const link: ControllerLink = new Hm10Link();
    const controller = createBleController({
      link, storage: store, saved: await loadBleSave(store),
      onAppActive: cb => { const sub = AppState.addEventListener('change', s => cb(s === 'active')); return () => sub.remove(); },
    });
    controller.connect().catch(() => undefined); // the error shows on Home with a Connect button
    return {
      source: createBleSource(controller), deviceId: BLE_DEVICE_ID, uid: BLE_UID,
      ble: { controller, local: createBleLocalDevice(controller) }, dispose: controller.dispose,
    };
  }
  if (DATA_SOURCE === 'firebase') {
    // Phase 5: Firestore source, once the Firebase project files exist.
    throw new Error('EXPO_PUBLIC_DATA_SOURCE=firebase is not wired up yet; use mock.');
  }
  const snapshot = await loadSnapshot(store, DEV_DEVICE_ID);
  const mock = createMockSource(DEV_DEVICE_ID);
  const source = createCachedSource(mock, DEV_DEVICE_ID, store, snapshot);
  return { source, uid: MOCK_UID, deviceId: DEV_DEVICE_ID, mockLocal: createMockLocalDevice(mock), dispose: mock.dispose };
}

/**
 * Provides the data source. Reading the cached snapshot from disk takes a few milliseconds, so children render
 * once it is loaded and every screen opens with the last good data (Table D-6: cached screen within 1 s).
 */
export function DataProvider({ children, value }: { children: ReactNode; value?: DataContextValue }) {
  const [ctx, setCtx] = useState<DataContextValue | null>(value ?? null);
  useEffect(() => {
    if (value) return;
    let dispose: (() => void) | undefined;
    let cancelled = false;
    createSource(AsyncStorage).then(c => {
      if (cancelled) { c.dispose?.(); return; }
      dispose = c.dispose;
      setCtx(c);
    });
    return () => { cancelled = true; dispose?.(); };
  }, [value]);
  if (!ctx) return null;
  return <DataContext.Provider value={ctx}>{children}</DataContext.Provider>;
}

export function useData(): DataContextValue {
  const ctx = useContext(DataContext);
  if (!ctx) throw new Error('useData must be used inside DataProvider');
  return ctx;
}

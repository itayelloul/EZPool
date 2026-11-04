import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { DATA_SOURCE, DEV_DEVICE_ID } from '../config';
import { createCachedSource, loadSnapshot, type KeyValueStore } from './cache';
import { MOCK_UID } from './mock/generate';
import { createMockSource } from './mock/mockSource';
import type { DataSource } from './source';
import { createMockLocalDevice } from '../net/mockLocal';

type MockLocal = ReturnType<typeof createMockLocalDevice>;
/** mockLocal stands in for the controller's LAN API in mock mode; otherwise the app talks HTTP to status.lanIp. */
interface DataContextValue { source: DataSource; deviceId: string; uid: string; mockLocal?: MockLocal }

const DataContext = createContext<DataContextValue | null>(null);

async function createSource(store: KeyValueStore): Promise<DataContextValue & { dispose?: () => void }> {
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

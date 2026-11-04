/** Typed live-data hooks. Screens use these and never touch the DataSource directly. */
import { useMemo } from 'react';
import { HOUR } from '../lib/formulas';
import { useData } from '../data/DataProvider';
import type { DoseFilter } from '../data/source';
import type { Alert, DailyRollup, Device, Dose, OwnerTest, Reading, UserProfile } from '../data/types';
import { dateKey } from '../lib/dates';
import { useSubscription } from './useSubscription';

/** Window start, floored to the hour so it stays stable across renders. */
const windowStart = (spanMs: number) => Math.floor((Date.now() - spanMs) / HOUR) * HOUR;

export function useDevice() {
  const { source, deviceId } = useData();
  return useSubscription<Device | null>((cb, onError) => source.watchDevice(deviceId, cb, onError), [source, deviceId]);
}

export function useLatestReading() {
  const { source, deviceId } = useData();
  return useSubscription<Reading | null>((cb, onError) => source.watchLatestReading(deviceId, cb, onError), [source, deviceId]);
}

export function useReadings(spanMs: number) {
  const { source, deviceId } = useData();
  const from = useMemo(() => windowStart(spanMs), [spanMs]);
  return useSubscription<Reading[]>((cb, onError) => source.watchReadings(deviceId, from, cb, onError), [source, deviceId, from]);
}

export function useDoses(filter: DoseFilter = 'all', limit = 30) {
  const { source, deviceId } = useData();
  return useSubscription<Dose[]>((cb, onError) => source.watchDoses(deviceId, { filter, limit }, cb, onError), [source, deviceId, filter, limit]);
}

export function useAlerts() {
  const { source, deviceId } = useData();
  return useSubscription<Alert[]>((cb, onError) => source.watchAlerts(deviceId, cb, onError), [source, deviceId]);
}

export function useTests(spanMs: number) {
  const { source, deviceId } = useData();
  const from = useMemo(() => windowStart(spanMs), [spanMs]);
  return useSubscription<OwnerTest[]>((cb, onError) => source.watchTests(deviceId, from, cb, onError), [source, deviceId, from]);
}

export function useRollups(spanMs: number) {
  const { source, deviceId } = useData();
  const from = useMemo(() => dateKey(windowStart(spanMs)), [spanMs]);
  return useSubscription<DailyRollup[]>((cb, onError) => source.watchRollups(deviceId, from, cb, onError), [source, deviceId, from]);
}

export function useUser() {
  const { source, uid } = useData();
  return useSubscription<UserProfile | null>((cb, onError) => source.watchUser(uid, cb, onError), [source, uid]);
}

/** Write actions available to screens. No dose or calibration commands here (constraint 1). */
export function useActions() {
  const { source, deviceId, uid } = useData();
  return useMemo(() => ({
    updateSettings: (patch: Parameters<typeof source.updateSettings>[1]) => source.updateSettings(deviceId, patch),
    markRefilled: (chem: Parameters<typeof source.markRefilled>[1]) => source.markRefilled(deviceId, chem),
    addTest: (t: Parameters<typeof source.addTest>[1]) => source.addTest(deviceId, t),
    markAlertSeen: (alertId: string) => source.markAlertSeen(deviceId, alertId),
    updateUser: (patch: Parameters<typeof source.updateUser>[1]) => source.updateUser(uid, patch),
    updateProbe: (patch: Parameters<typeof source.updateProbe>[1]) => source.updateProbe(deviceId, patch),
  }), [source, deviceId, uid]);
}

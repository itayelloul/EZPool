/**
 * Last-good snapshot cache (Build Plan Section 4.6): latest reading, device (status, settings, supply), alerts,
 * recent doses and the last 24 h of readings are saved on every update and served instantly on the next open,
 * flagged fromCache until the live source answers. Wraps any DataSource, so it sits in front of Firestore too.
 */
import { DAY, HOUR } from '../lib/formulas';
import type { DataSource, ErrorListener, Listener, SnapshotMeta, Unsubscribe } from './source';
import type { Alert, Device, Dose, Reading } from './types';

export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export interface Snapshot {
  savedAt: number;
  device?: Device | null;
  latest?: Reading | null;
  alerts?: Alert[];
  /** Newest first, unfiltered. */
  doses?: Dose[];
  /** Ascending, last 24 h. */
  readings?: Reading[];
}

const VERSION = 1;
export const snapshotKey = (deviceId: string) => `ezpool:snapshot:v${VERSION}:${deviceId}`;
const CACHED: SnapshotMeta = { fromCache: true, hasPendingWrites: false };
const MAX_DOSES = 30;
const SERIES_MS = DAY;

export async function loadSnapshot(store: KeyValueStore, deviceId: string): Promise<Snapshot | null> {
  try {
    const raw = await store.getItem(snapshotKey(deviceId));
    return raw ? (JSON.parse(raw) as Snapshot) : null;
  } catch {
    return null; // a corrupt or unreadable cache must never block the app
  }
}

export function createCachedSource(
  inner: DataSource, deviceId: string, store: KeyValueStore, initial: Snapshot | null,
  opts: { persistDelayMs?: number } = {},
): DataSource & { snapshot(): Snapshot; flush(): Promise<void> } {
  const snap: Snapshot = initial ?? { savedAt: 0 };
  let timer: ReturnType<typeof setTimeout> | null = null;
  const persist = async () => {
    timer = null;
    snap.savedAt = Date.now();
    try { await store.setItem(snapshotKey(deviceId), JSON.stringify(snap)); } catch { /* best effort */ }
  };
  const schedule = () => { if (!timer) timer = setTimeout(persist, opts.persistDelayMs ?? 1000); };

  /** Emit the cached value once (if any), then forward live values and record them. */
  function cached<T>(
    cachedValue: T | undefined, cb: Listener<T>, subscribe: (cb: Listener<T>, onError?: ErrorListener) => Unsubscribe,
    save?: (v: T) => void, onError?: ErrorListener,
  ): Unsubscribe {
    let gotLive = false;
    const unsub = subscribe((v, meta) => {
      gotLive = true;
      if (save) { save(v); schedule(); }
      cb(v, meta);
    }, onError);
    if (!gotLive && cachedValue !== undefined) cb(cachedValue, CACHED);
    return unsub;
  }
  const mine = (id: string) => id === deviceId;

  return {
    watchTests: (id, fromMs, cb, onError) => inner.watchTests(id, fromMs, cb, onError),
    watchRollups: (id, fromDate, cb, onError) => inner.watchRollups(id, fromDate, cb, onError),
    watchUser: (uid, cb, onError) => inner.watchUser(uid, cb, onError),
    updateSettings: (id, patch) => inner.updateSettings(id, patch),
    markRefilled: (id, chem) => inner.markRefilled(id, chem),
    addTest: (id, test) => inner.addTest(id, test),
    markAlertSeen: (id, alertId) => inner.markAlertSeen(id, alertId),
    updateUser: (uid, patch) => inner.updateUser(uid, patch),
    updateProbe: (id, patch) => inner.updateProbe(id, patch),

    snapshot: () => snap,
    flush: async () => { if (timer) clearTimeout(timer); await persist(); },

    watchDevice: (id, cb, onError) => mine(id)
      ? cached(snap.device, cb, (c, e) => inner.watchDevice(id, c, e), v => { snap.device = v; }, onError)
      : inner.watchDevice(id, cb, onError),
    watchLatestReading: (id, cb, onError) => mine(id)
      ? cached(snap.latest, cb, (c, e) => inner.watchLatestReading(id, c, e), v => { snap.latest = v; }, onError)
      : inner.watchLatestReading(id, cb, onError),
    watchAlerts: (id, cb, onError) => mine(id)
      ? cached(snap.alerts, cb, (c, e) => inner.watchAlerts(id, c, e), v => { snap.alerts = v; }, onError)
      : inner.watchAlerts(id, cb, onError),
    watchDoses: (id, q, cb, onError) => {
      if (!mine(id) || q.filter !== 'all') return inner.watchDoses(id, q, cb, onError);
      const fromCache = snap.doses && snap.doses.length >= Math.min(q.limit, MAX_DOSES) ? snap.doses.slice(0, q.limit) : undefined;
      return cached(fromCache, cb, (c, e) => inner.watchDoses(id, q, c, e), v => {
        if (q.limit >= MAX_DOSES || !snap.doses || v.length >= snap.doses.length) snap.doses = v.slice(0, MAX_DOSES);
      }, onError);
    },
    watchReadings: (id, fromMs, cb, onError) => {
      if (!mine(id)) return inner.watchReadings(id, fromMs, cb, onError);
      // Only short windows can be served from the 24 h cache; longer ones wait for live data.
      const covers = fromMs >= Date.now() - SERIES_MS - HOUR;
      const fromCache = covers && snap.readings ? snap.readings.filter(r => r.sampleTs >= fromMs) : undefined;
      return cached(fromCache, cb, (c, e) => inner.watchReadings(id, fromMs, c, e), v => {
        const cut = Date.now() - SERIES_MS;
        if (v.length && v[0].sampleTs <= cut + HOUR) snap.readings = v.filter(r => r.sampleTs >= cut);
      }, onError);
    },
  };
}

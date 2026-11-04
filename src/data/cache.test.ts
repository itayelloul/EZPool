import { MIN } from '../lib/formulas';
import { createCachedSource, loadSnapshot, snapshotKey, type KeyValueStore } from './cache';
import { createMockSource } from './mock/mockSource';
import type { SnapshotMeta } from './source';

const NOW = new Date(2026, 10, 3, 19, 40).getTime();
const memoryStore = (): KeyValueStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: async k => data.get(k) ?? null, setItem: async (k, v) => { data.set(k, v); } };
};

beforeEach(() => { jest.useFakeTimers({ now: NOW }); });
afterEach(() => { jest.useRealTimers(); });

async function firstSession(store: KeyValueStore) {
  const inner = createMockSource('demo-device', { nowMs: NOW, tick: false });
  const src = createCachedSource(inner, 'demo-device', store, await loadSnapshot(store, 'demo-device'));
  const unsubs = [
    src.watchDevice('demo-device', () => {}), src.watchLatestReading('demo-device', () => {}),
    src.watchAlerts('demo-device', () => {}), src.watchDoses('demo-device', { filter: 'all', limit: 30 }, () => {}),
    src.watchReadings('demo-device', NOW - 24 * 60 * MIN, () => {}),
  ];
  jest.advanceTimersByTime(10);
  await src.flush();
  unsubs.forEach(u => u());
  return inner;
}

test('a new session gets the saved snapshot first, flagged fromCache, then live data', async () => {
  const store = memoryStore();
  const first = await firstSession(store);
  const lastReading = first.db.readings[first.db.readings.length - 1];

  // Second session: the phone is offline, like Firestore offline the inner source answers fromCache.
  const inner = createMockSource('demo-device', { nowMs: NOW + 60 * MIN, tick: false });
  const src = createCachedSource(inner, 'demo-device', store, await loadSnapshot(store, 'demo-device'));
  const seen: { id: string; meta: SnapshotMeta }[] = [];
  src.watchLatestReading('demo-device', (r, meta) => seen.push({ id: r!.id, meta }));
  expect(seen).toEqual([{ id: lastReading.id, meta: { fromCache: true, hasPendingWrites: false } }]);
  jest.advanceTimersByTime(10);
  expect(seen[1].meta.fromCache).toBe(false);
});

test('the cached 24 h series and recent doses are served immediately', async () => {
  const store = memoryStore();
  await firstSession(store);
  const src = createCachedSource(
    createMockSource('demo-device', { nowMs: NOW, tick: false }), 'demo-device', store,
    await loadSnapshot(store, 'demo-device'),
  );
  let n = 0, doses = 0;
  src.watchReadings('demo-device', NOW - 12 * 60 * MIN, rs => { n = rs.length; });
  src.watchDoses('demo-device', { filter: 'all', limit: 10 }, ds => { doses = ds.length; });
  expect(n).toBeGreaterThan(30);
  expect(doses).toBe(10);
});

test('filtered dose views and long windows are not served from the small cache', async () => {
  const store = memoryStore();
  await firstSession(store);
  const src = createCachedSource(
    createMockSource('demo-device', { nowMs: NOW, tick: false }), 'demo-device', store,
    await loadSnapshot(store, 'demo-device'),
  );
  const sync: string[] = [];
  src.watchDoses('demo-device', { filter: 'skipped', limit: 30 }, () => sync.push('skipped'));
  src.watchReadings('demo-device', NOW - 7 * 24 * 60 * MIN, () => sync.push('7d'));
  expect(sync).toEqual([]);
});

test('a corrupt snapshot is ignored', async () => {
  const store = memoryStore();
  store.data.set(snapshotKey('demo-device'), '{not json');
  expect(await loadSnapshot(store, 'demo-device')).toBeNull();
});

test('offline writes are flagged pending until back online', async () => {
  const inner = createMockSource('demo-device', { nowMs: NOW, tick: false });
  const metas: SnapshotMeta[] = [];
  inner.watchDevice('demo-device', (_d, m) => metas.push(m));
  jest.advanceTimersByTime(10);
  inner.setOnline(false);
  await inner.updateSettings('demo-device', { pausedDosing: true });
  expect(metas[metas.length - 1]).toEqual({ fromCache: true, hasPendingWrites: true });
  inner.setOnline(true);
  expect(metas[metas.length - 1]).toEqual({ fromCache: false, hasPendingWrites: false });
});

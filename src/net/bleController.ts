/**
 * The Bluetooth controller connection: link -> client -> store, plus the owner's own data that only lives on this phone
 * (settings the firmware does not hold, refill dates, tests, seen alerts). Everything is saved to the phone so the app
 * opens with the last data even when the controller is out of range. Reconnects on its own while the app is open.
 */
import type { DeviceSettings, OwnerTest, UserProfile } from '../data/types';
import type { KeyValueStore } from '../data/cache';
import { FirmwareClient, type BleLink } from './firmwareClient';
import { FirmwareStore, type LinkState } from './firmwareStore';

export interface ControllerLink extends BleLink {
  /** Connects to the module (the remembered one first, otherwise the first match from a scan). */
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  onState(h: (s: LinkState) => void): () => void;
  /** Id and name of the module last connected, to remember for next time. */
  readonly module: { id: string; name: string | null } | null;
  setRemembered(id: string | null): void;
  destroy(): void;
}

/** What only the phone knows. */
export interface PhoneState {
  createdAt: number;
  module: { id: string; name: string | null } | null;
  /** Owner settings; the firmware's own values replace poolGal, strengths and targets whenever it has them. */
  settings: DeviceSettings;
  lastRefill: { chlorine: number; acid: number };
  probe: { phInstalled: number; fcInstalled?: number };
  lastCalibrationPh?: number;
  /** Last chlorine correction this phone sent (CALCL / CLRESET); the firmware does not report it. */
  lastCalibrationFc?: number;
  fcOffsetPpm?: number;
  tests: OwnerTest[];
  seenAlertIds: string[];
  user: UserProfile;
}

/** Demo defaults: a bucket-sized "pool", household bleach and vinegar, the plan's targets. */
export function defaultPhoneState(nowMs: number): PhoneState {
  let tz = 'UTC';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC'; } catch { /* keep UTC */ }
  return {
    createdAt: nowMs,
    module: null,
    settings: {
      poolGal: 10, surface: 'plaster', fcTargetPpm: 2, phTargetLow: 7.2, phTargetHigh: 7.8, dailyChlorineLimitMl: 1000,
      pausedDosing: false, capacityGal: 1, clPct: 8.25, acidPct: 5, updatedAt: nowMs,
    },
    lastRefill: { chlorine: nowMs, acid: nowMs },
    probe: { phInstalled: nowMs },
    tests: [],
    seenAlertIds: [],
    user: {
      email: '', createdAt: nowMs, fcmTokens: [], notifyPush: true, notifyEmail: false,
      quietStartMin: 22 * 60, quietEndMin: 7 * 60, tz,
    },
  };
}

export const BLE_STORAGE_KEY = 'ezpool:ble:v1';
const RETRY_MS = [2000, 5000, 15_000, 30_000];

export type BleController = ReturnType<typeof createBleController>;

export async function loadBleSave(storage: KeyValueStore): Promise<string | null> {
  try { return await storage.getItem(BLE_STORAGE_KEY); } catch { return null; }
}

export function createBleController(opts: {
  link: ControllerLink; storage: KeyValueStore; saved: string | null; now?: () => number;
  /** Called with a listener for app foreground/background; returns an unsubscribe. */
  onAppActive?: (cb: (active: boolean) => void) => () => void;
  persistDelayMs?: number;
}) {
  const now = opts.now ?? Date.now;
  const { link, storage } = opts;
  const store = new FirmwareStore(now);
  const client = new FirmwareClient(link);
  let phone = defaultPhoneState(now());
  const phoneSubs = new Set<() => void>();

  if (opts.saved) {
    try {
      const parsed = JSON.parse(opts.saved) as { store?: string; phone?: Partial<PhoneState> };
      if (parsed.store) store.hydrate(parsed.store);
      if (parsed.phone) phone = { ...phone, ...parsed.phone, settings: { ...phone.settings, ...parsed.phone.settings } };
    } catch { /* start fresh */ }
  }
  link.setRemembered(phone.module?.id ?? null);

  let timer: ReturnType<typeof setTimeout> | null = null;
  const persist = async () => {
    timer = null;
    try { await storage.setItem(BLE_STORAGE_KEY, JSON.stringify({ store: store.toJSON(), phone })); } catch { /* best effort */ }
  };
  const schedule = () => { if (!timer) timer = setTimeout(persist, opts.persistDelayMs ?? 1000); };

  function updatePhone(fn: (p: PhoneState) => PhoneState) {
    phone = fn(phone);
    phoneSubs.forEach(f => f());
    schedule();
  }

  // Wiring: every line goes through the store.
  client.attach();
  client.onEvent(e => store.handle(e));
  store.subscribe(schedule);

  let active = true;
  let wantConnected = true;
  let attempt = 0;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let connecting: Promise<void> | null = null;

  const clearRetry = () => { if (retry) { clearTimeout(retry); retry = null; } };
  const scheduleRetry = () => {
    clearRetry();
    if (!active || !wantConnected) return;
    retry = setTimeout(() => { void connect().catch(() => undefined); }, RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]);
    attempt++;
  };

  const offState = link.onState(s => {
    if (s === 'connected') {
      attempt = 0;
      clearRetry();
      store.setLink('connected');
      if (link.module) updatePhone(p => ({ ...p, module: link.module }));
      // Fill settings (CFG) or learn there are none (ERR,GET,NO_SETTINGS).
      void client.get().catch(() => undefined);
    } else if (s === 'connecting') {
      store.setLink('connecting', store.state.linkError);
    } else {
      store.setLink('disconnected', store.state.linkError);
      if (!connecting) scheduleRetry(); // dropped after being connected
    }
  });

  /** Connect now (the Connect button, app start, foreground). Rejects with a message the owner can act on. */
  function connect(): Promise<void> {
    wantConnected = true;
    if (link.isConnected()) return Promise.resolve();
    if (connecting) return connecting;
    clearRetry();
    connecting = link.connect()
      .then(() => { store.setLink('connected', null); })
      .catch((e: unknown) => {
        store.setLink('disconnected', e instanceof Error ? e.message : String(e));
        scheduleRetry();
        throw e;
      })
      .finally(() => { connecting = null; });
    return connecting;
  }

  const offActive = opts.onAppActive?.(isActive => {
    active = isActive;
    if (isActive) { attempt = 0; void connect().catch(() => undefined); } else clearRetry();
  });

  return {
    store,
    client,
    get phone() { return phone; },
    subscribePhone(fn: () => void) { phoneSubs.add(fn); return () => { phoneSubs.delete(fn); }; },
    updatePhone,
    connect,
    /** Forget the remembered module so the next connect scans again (a replaced or different HM-10). */
    forgetModule() {
      link.setRemembered(null);
      updatePhone(p => ({ ...p, module: null }));
    },
    flush: async () => { if (timer) clearTimeout(timer); await persist(); },
    dispose() {
      wantConnected = false;
      clearRetry();
      offState();
      offActive?.();
      client.detach();
      if (timer) { clearTimeout(timer); void persist(); }
      void link.disconnect();
      link.destroy();
    },
  };
}

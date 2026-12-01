/**
 * Line transport over an HM-10 style BLE module (service FFE0, characteristic FFE1), using react-native-ble-plx.
 * Native only: DataProvider loads this file lazily, so web, Expo Go and Jest never import the BLE library.
 */
import { PermissionsAndroid, Platform } from 'react-native';
import { BleManager, State, type Device, type Subscription } from 'react-native-ble-plx';
import { LineBuffer } from './firmwareProtocol';
import type { ControllerLink } from './bleController';
import type { LinkState } from './firmwareStore';

const SERVICE = '0000ffe0-0000-1000-8000-00805f9b34fb';
const CHAR = '0000ffe1-0000-1000-8000-00805f9b34fb';
/** HM-10 and its clones advertise as HMSoft, BT05, DSD TECH, MLT-BT05, JDY-08 and so on. */
const NAME_MATCH = /HMSoft|BT0?5|DSD|HM-?10|JDY|MLT|EZ ?Pool/i;
const SCAN_MS = 15_000;
const CHUNK = 20; // HM-10 accepts at most 20 bytes per write

/** A connection failure with a message the owner can act on. */
export class LinkError extends Error {}

async function androidPermissions(): Promise<void> {
  if (Platform.OS !== 'android') return;
  const perms = Number(Platform.Version) >= 31
    ? [PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN, PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT]
    : [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION]; // Android 11 and older need it to scan
  const res = await PermissionsAndroid.requestMultiple(perms);
  if (perms.some(p => res[p] !== PermissionsAndroid.RESULTS.GRANTED)) {
    throw new LinkError('EZ Pool needs the Nearby devices permission to reach the controller. Allow it in Settings.');
  }
}

export class Hm10Link implements ControllerLink {
  private mgr = new BleManager();
  private dev: Device | null = null;
  private writeWithResponse = false;
  private lines = new LineBuffer();
  private handlers = new Set<(line: string) => void>();
  private stateHandlers = new Set<(s: LinkState) => void>();
  private subs: Subscription[] = [];
  private remembered: string | null = null;
  module: { id: string; name: string | null } | null = null;

  constructor(rememberedId: string | null = null) { this.remembered = rememberedId; }

  onState(h: (s: LinkState) => void) { this.stateHandlers.add(h); return () => { this.stateHandlers.delete(h); }; }
  private emit(s: LinkState) { this.stateHandlers.forEach(h => h(s)); }
  onLine(h: (line: string) => void) { this.handlers.add(h); return () => { this.handlers.delete(h); }; }
  isConnected() { return this.dev != null; }
  setRemembered(id: string | null) { this.remembered = id; }

  private async poweredOn(): Promise<void> {
    const state = await new Promise<State>(resolve => {
      const timer = setTimeout(() => { sub.remove(); resolve(State.Unknown); }, 5000);
      const sub = this.mgr.onStateChange(s => {
        if (s === State.Unknown || s === State.Resetting) return; // still starting up
        clearTimeout(timer); sub.remove(); resolve(s);
      }, true);
    });
    if (state === State.PoweredOn) return;
    if (state === State.PoweredOff) throw new LinkError('Bluetooth is off. Turn it on to connect to the controller.');
    if (state === State.Unauthorized) throw new LinkError('EZ Pool is not allowed to use Bluetooth. Allow it in Settings.');
    if (state === State.Unsupported) throw new LinkError('This phone does not support Bluetooth Low Energy.');
    throw new LinkError('Bluetooth is not ready. Try again in a moment.');
  }

  private scan(): Promise<Device> {
    return new Promise<Device>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.mgr.stopDeviceScan();
        reject(new LinkError('No controller found. Check it is powered and within about 10 m, and that no other app is connected to it.'));
      }, SCAN_MS);
      this.mgr.startDeviceScan(null, null, (err, d) => {
        if (err) { clearTimeout(timer); this.mgr.stopDeviceScan(); reject(new LinkError(err.message)); return; }
        const name = d?.name ?? d?.localName ?? '';
        const hasService = d?.serviceUUIDs?.some(u => u.toLowerCase() === SERVICE || u.toLowerCase() === 'ffe0');
        if (d && (NAME_MATCH.test(name) || hasService)) {
          clearTimeout(timer); this.mgr.stopDeviceScan(); resolve(d);
        }
      });
    });
  }

  async connect(): Promise<void> {
    if (this.dev) return;
    this.emit('connecting');
    try {
      await androidPermissions();
      await this.poweredOn();
      let d: Device | null = null;
      if (this.remembered) {
        d = await this.mgr.connectToDevice(this.remembered, { timeout: 8000 }).catch(() => null);
      }
      if (!d) d = await (await this.scan()).connect({ timeout: 10_000 });
      await this.attach(d);
    } catch (e) {
      this.dev = null;
      this.emit('disconnected');
      throw e instanceof LinkError ? e : new LinkError(e instanceof Error ? e.message : String(e));
    }
  }

  private async attach(d: Device) {
    await d.discoverAllServicesAndCharacteristics();
    const chars = await d.characteristicsForService(SERVICE).catch(() => []);
    const ch = chars.find(c => c.uuid.toLowerCase() === CHAR);
    if (!ch) {
      await d.cancelConnection().catch(() => undefined);
      throw new LinkError('That Bluetooth device is not an HM-10 (no FFE1 characteristic).');
    }
    this.writeWithResponse = !ch.isWritableWithoutResponse;
    this.dev = d;
    this.module = { id: d.id, name: d.name ?? d.localName ?? null };
    this.remembered = d.id;
    this.lines.clear();
    this.subs.forEach(s => s.remove());
    this.subs = [
      d.onDisconnected(() => { this.dev = null; this.subs.forEach(s => s.remove()); this.subs = []; this.emit('disconnected'); }),
      d.monitorCharacteristicForService(SERVICE, CHAR, (err, c) => {
        if (err || !c?.value) return;
        for (const line of this.lines.push(atob(c.value))) this.handlers.forEach(h => h(line));
      }),
    ];
    this.emit('connected');
  }

  async write(text: string) {
    const d = this.dev;
    if (!d) throw new Error('not connected');
    for (let i = 0; i < text.length; i += CHUNK) {
      const chunk = btoa(text.slice(i, i + CHUNK));
      if (this.writeWithResponse) await d.writeCharacteristicWithResponseForService(SERVICE, CHAR, chunk);
      else await d.writeCharacteristicWithoutResponseForService(SERVICE, CHAR, chunk);
    }
  }

  async disconnect() { await this.dev?.cancelConnection().catch(() => undefined); }
  destroy() { this.mgr.stopDeviceScan(); this.subs.forEach(s => s.remove()); void this.mgr.destroy(); }
}

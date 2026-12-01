/**
 * Line transport over an HM-10 (service FFE0, characteristic FFE1) using Chrome / Edge Web Bluetooth, so the web build
 * can talk to the real controller from a laptop. Metro picks this file over bleLink.ts on web; same exports.
 *
 * Browsers only let a page open the device chooser from a click, so the first connection of each page load comes from
 * the Connect button. After that the page keeps the device and reconnects to it on its own.
 */
import { LineBuffer } from './firmwareProtocol';
import type { ControllerLink } from './bleController';
import type { LinkState } from './firmwareStore';

const SERVICE = 0xffe0;
const CHAR = 0xffe1;
/** HM-10 and its clones advertise as HMSoft, BT05, DSD TECH, MLT-BT05, JDY-08 and so on (see bleLink.ts). */
const NAME_PREFIXES = ['HMSoft', 'BT05', 'BT-05', 'DSD', 'HM-10', 'HM10', 'JDY', 'MLT', 'EZ Pool', 'EZPool'];
const CONNECT_MS = 10_000;
const CHUNK = 20; // HM-10 accepts at most 20 bytes per write

// The parts of Web Bluetooth used here (TypeScript's DOM types do not include it).
interface Characteristic extends EventTarget {
  value?: DataView;
  properties: { writeWithoutResponse: boolean };
  startNotifications(): Promise<Characteristic>;
  writeValueWithResponse?(data: BufferSource): Promise<void>;
  writeValueWithoutResponse?(data: BufferSource): Promise<void>;
  writeValue(data: BufferSource): Promise<void>;
}
interface Gatt {
  connected: boolean;
  connect(): Promise<Gatt>;
  disconnect(): void;
  getPrimaryService(s: number): Promise<{ getCharacteristic(c: number): Promise<Characteristic> }>;
}
interface BtDevice extends EventTarget { id: string; name?: string; gatt?: Gatt }
interface WebBluetooth {
  getAvailability?(): Promise<boolean>;
  getDevices?(): Promise<BtDevice[]>;
  requestDevice(o: { filters: ({ services: number[] } | { namePrefix: string })[]; optionalServices: number[] }): Promise<BtDevice>;
}
const bluetooth = (): WebBluetooth | undefined =>
  (globalThis.navigator as (Navigator & { bluetooth?: WebBluetooth }) | undefined)?.bluetooth;
/** True during the few seconds after a click, when the browser allows the device chooser. */
const userJustClicked = () =>
  (globalThis.navigator as (Navigator & { userActivation?: { isActive: boolean } }) | undefined)?.userActivation?.isActive ?? true;

/** A connection failure with a message the owner can act on. */
export class LinkError extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new LinkError(message)), ms);
    p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}

export class Hm10Link implements ControllerLink {
  private device: BtDevice | null = null;
  private ch: Characteristic | null = null;
  private listened: { device: BtDevice | null; ch: Characteristic | null } = { device: null, ch: null };
  private lines = new LineBuffer();
  private handlers = new Set<(line: string) => void>();
  private stateHandlers = new Set<(s: LinkState) => void>();
  private remembered: string | null = null;
  private decoder = new TextDecoder();
  private encoder = new TextEncoder();
  module: { id: string; name: string | null } | null = null;

  constructor(rememberedId: string | null = null) { this.remembered = rememberedId; }

  onState(h: (s: LinkState) => void) { this.stateHandlers.add(h); return () => { this.stateHandlers.delete(h); }; }
  private emit(s: LinkState) { this.stateHandlers.forEach(h => h(s)); }
  onLine(h: (line: string) => void) { this.handlers.add(h); return () => { this.handlers.delete(h); }; }
  isConnected() { return this.ch != null && !!this.device?.gatt?.connected; }
  setRemembered(id: string | null) { this.remembered = id; if (!id) this.device = null; }

  /** The device to connect to: this page's, one the browser already allowed, or the user's pick from the chooser. */
  private async pick(bt: WebBluetooth): Promise<BtDevice> {
    if (this.device) return this.device;
    // Chrome can return devices allowed on an earlier visit (only with its new Bluetooth permissions turned on).
    const known = await bt.getDevices?.().catch(() => []) ?? [];
    const again = known.find(d => d.id === this.remembered);
    if (again) return again;
    if (!userJustClicked()) throw new LinkError('Click Connect and choose your controller (HMSoft or similar) from the list.');
    try {
      return await bt.requestDevice({
        filters: [{ services: [SERVICE] }, ...NAME_PREFIXES.map(namePrefix => ({ namePrefix }))],
        optionalServices: [SERVICE],
      });
    } catch (e) {
      const name = e instanceof Error ? e.name : '';
      if (name === 'NotFoundError') throw new LinkError('No controller chosen. Click Connect and pick it from the list. If it is not listed, check it is powered, within about 10 m, and not connected to a phone.');
      if (name === 'SecurityError') throw new LinkError('Click Connect and choose your controller (HMSoft or similar) from the list.');
      throw e;
    }
  }

  async connect(): Promise<void> {
    if (this.isConnected()) return;
    const bt = bluetooth();
    if (!bt) throw new LinkError('This browser cannot use Bluetooth. Open the app in Chrome or Edge.');
    if (bt.getAvailability && !(await bt.getAvailability().catch(() => true))) {
      throw new LinkError('Bluetooth is off or this computer has none. Turn it on and try again.');
    }
    // Picking needs no "connecting" state: background retries that are waiting for a click fail here quietly.
    const device = await this.pick(bt);
    this.emit('connecting');
    try {
      if (!device.gatt) throw new LinkError('That Bluetooth device cannot be connected to.');
      const gatt = await withTimeout(device.gatt.connect(), CONNECT_MS,
        'The controller did not answer. Check it is powered and that no phone is connected to it.');
      const service = await gatt.getPrimaryService(SERVICE).catch(() => null);
      const ch = service && await service.getCharacteristic(CHAR).catch(() => null);
      if (!ch) {
        gatt.disconnect();
        throw new LinkError('That Bluetooth device is not an HM-10 (no FFE0 service).');
      }
      await ch.startNotifications();
      this.attach(device, ch);
    } catch (e) {
      this.ch = null;
      this.emit('disconnected');
      throw e instanceof LinkError ? e : new LinkError(e instanceof Error ? e.message : String(e));
    }
  }

  private onDisconnected = () => { this.ch = null; this.emit('disconnected'); };
  private onValue = (e: Event) => this.received(e.target as Characteristic);

  private attach(device: BtDevice, ch: Characteristic) {
    // A reconnect may hand back the same objects or new ones; listen to each exactly once.
    if (this.listened.device !== device) {
      this.listened.device?.removeEventListener('gattserverdisconnected', this.onDisconnected);
      device.addEventListener('gattserverdisconnected', this.onDisconnected);
    }
    if (this.listened.ch !== ch) {
      this.listened.ch?.removeEventListener('characteristicvaluechanged', this.onValue);
      ch.addEventListener('characteristicvaluechanged', this.onValue);
    }
    this.listened = { device, ch };
    this.device = device;
    this.ch = ch;
    this.module = { id: device.id, name: device.name ?? null };
    this.remembered = device.id;
    this.lines.clear();
    this.emit('connected');
  }

  private received(ch: Characteristic) {
    if (!ch.value) return;
    const text = this.decoder.decode(new Uint8Array(ch.value.buffer, ch.value.byteOffset, ch.value.byteLength));
    for (const line of this.lines.push(text)) this.handlers.forEach(h => h(line));
  }

  async write(text: string) {
    const ch = this.ch;
    if (!ch || !this.isConnected()) throw new Error('not connected');
    const bytes = this.encoder.encode(text);
    for (let i = 0; i < bytes.length; i += CHUNK) {
      const chunk = bytes.slice(i, i + CHUNK);
      if (ch.properties.writeWithoutResponse && ch.writeValueWithoutResponse) await ch.writeValueWithoutResponse(chunk);
      else if (ch.writeValueWithResponse) await ch.writeValueWithResponse(chunk);
      else await ch.writeValue(chunk);
    }
  }

  async disconnect() { this.device?.gatt?.disconnect(); }
  destroy() { this.device?.gatt?.disconnect(); this.handlers.clear(); this.stateHandlers.clear(); }
}

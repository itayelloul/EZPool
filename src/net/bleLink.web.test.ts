/**
 * The browser (Web Bluetooth) HM-10 link, against a fake navigator.bluetooth that behaves like Chrome's:
 * the chooser only opens after a click, the device stays usable for reconnects, notifications arrive in pieces.
 */
import { createBleController } from './bleController';
import { Hm10Link, LinkError } from './bleLink.web';
import type { LinkState } from './firmwareStore';

class FakeChar extends EventTarget {
  value?: DataView;
  properties = { writeWithoutResponse: true };
  written: string[] = [];
  reply: (line: string) => string | null = () => null;
  async startNotifications() { return this; }
  async writeValueWithoutResponse(d: Uint8Array) {
    const text = new TextDecoder().decode(d);
    this.written.push(text);
    const r = text.endsWith('\n') ? this.reply(this.written.join('').trim().split('\n').pop()!) : null;
    if (r) setTimeout(() => this.notify(`${r}\r\n`), 0);
  }
  async writeValue(d: Uint8Array) { return this.writeValueWithoutResponse(d); }
  notify(text: string) {
    this.value = new DataView(new TextEncoder().encode(text).buffer);
    this.dispatchEvent(new Event('characteristicvaluechanged'));
  }
}

function fakeChrome() {
  const ch = new FakeChar();
  const device = new EventTarget() as EventTarget & { id: string; name: string; gatt: unknown };
  const gatt = {
    connected: false,
    async connect() { gatt.connected = true; return gatt; },
    disconnect() { gatt.connected = false; device.dispatchEvent(new Event('gattserverdisconnected')); },
    async getPrimaryService(s: number) {
      if (s !== 0xffe0) throw new Error('NotFoundError');
      return { getCharacteristic: async (c: number) => { if (c !== 0xffe1) throw new Error('NotFoundError'); return ch; } };
    },
  };
  Object.assign(device, { id: 'web-id-1', name: 'HMSoft', gatt });
  const nav = {
    userActivation: { isActive: false },
    bluetooth: {
      getAvailability: async () => true,
      requestDevice: jest.fn(async () => {
        if (!nav.userActivation.isActive) throw Object.assign(new Error('Must be handling a user gesture'), { name: 'SecurityError' });
        return device;
      }),
    },
  };
  Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true });
  return { ch, gatt, nav };
}

const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
afterEach(() => { if (original) Object.defineProperty(globalThis, 'navigator', original); });

const states = (link: Hm10Link) => { const s: LinkState[] = []; link.onState(x => s.push(x)); return s; };

test('a browser without Web Bluetooth gets a plain explanation', async () => {
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
  await expect(new Hm10Link().connect()).rejects.toThrow(/Chrome or Edge/);
});

test('without a click it asks for one, quietly; after a click it connects and reads lines', async () => {
  const { ch, nav } = fakeChrome();
  const link = new Hm10Link();
  const seen = states(link);
  await expect(link.connect()).rejects.toThrow(/Click Connect/);
  expect(nav.bluetooth.requestDevice).not.toHaveBeenCalled();
  expect(seen).toEqual([]); // a background retry must not flash "Connecting…"

  nav.userActivation.isActive = true;
  await link.connect();
  expect(seen).toEqual(['connecting', 'connected']);
  expect(link.isConnected()).toBe(true);
  expect(link.module).toEqual({ id: 'web-id-1', name: 'HMSoft' });

  const lines: string[] = [];
  link.onLine(l => lines.push(l));
  ch.notify('DATA,2.05,7.5');
  ch.notify('1,82.3\r\nDOSE,CL,1.0,0.3\r\n');
  expect(lines).toEqual(['DATA,2.05,7.51,82.3', 'DOSE,CL,1.0,0.3']);

  await link.write('SET,20000,12.5,31.45,1.5,2.5,7.2,7.8\n');
  expect(ch.written.every(c => new TextEncoder().encode(c).length <= 20)).toBe(true);
  expect(ch.written.join('')).toBe('SET,20000,12.5,31.45,1.5,2.5,7.2,7.8\n');
});

test('a dropped link reconnects without another click, and lines are not delivered twice', async () => {
  const { ch, gatt, nav } = fakeChrome();
  nav.userActivation.isActive = true;
  const link = new Hm10Link();
  const seen = states(link);
  await link.connect();
  nav.userActivation.isActive = false;
  gatt.disconnect();
  expect(link.isConnected()).toBe(false);
  await link.connect();
  expect(nav.bluetooth.requestDevice).toHaveBeenCalledTimes(1);
  expect(seen).toEqual(['connecting', 'connected', 'disconnected', 'connecting', 'connected']);
  const lines: string[] = [];
  link.onLine(l => lines.push(l));
  ch.notify('PONG\r\n');
  expect(lines).toEqual(['PONG']);
});

test('cancelling the chooser says what to check', async () => {
  const { nav } = fakeChrome();
  nav.userActivation.isActive = true;
  nav.bluetooth.requestDevice.mockRejectedValueOnce(Object.assign(new Error('User cancelled'), { name: 'NotFoundError' }));
  const err = await new Hm10Link().connect().catch(e => e);
  expect(err).toBeInstanceOf(LinkError);
  expect(err.message).toMatch(/No controller chosen.*not connected to a phone/);
});

test('works under the controller: connecting asks the Uno for its settings', async () => {
  const { ch, nav } = fakeChrome();
  ch.reply = l => (l === 'GET' ? 'CFG,10.0,8.25,5.00,1.50,2.50,7.20,7.80' : null);
  nav.userActivation.isActive = true;
  const storage = { getItem: async () => null, setItem: async () => {} };
  const ctl = createBleController({ link: new Hm10Link(), storage, saved: null, persistDelayMs: 0 });
  await ctl.connect();
  await new Promise(r => setTimeout(r, 20));
  expect(ch.written.join('')).toContain('GET\n');
  expect(ctl.store.state.settings).toMatchObject({ poolGal: 10, clPct: 8.25 });
  expect(ctl.phone.module).toEqual({ id: 'web-id-1', name: 'HMSoft' });
  ctl.dispose();
});

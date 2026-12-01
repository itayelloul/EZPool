import { parseFirmwareLine as P, LineBuffer, cmd } from './firmwareProtocol';
import { FirmwareClient, type BleLink, LinkDown, NoReply } from './firmwareClient';
import { FirmwareStore } from './firmwareStore';

test('parses every message in the firmware header', () => {
  expect(P('READY')).toEqual({ t: 'ready' });
  expect(P('DATA,2.05,7.51,82.3')).toEqual({ t: 'data', cl: 2.05, ph: 7.51, tempF: 82.3 });
  expect(P('DATA,NA,NA,NA')).toEqual({ t: 'data', cl: null, ph: null, tempF: null });
  expect(P('DOSE,ACID,12.3,3.7')).toEqual({ t: 'dose', chem: 'ACID', ml: 12.3, sec: 3.7 });
  expect(P('PRIME,CL,50.0,15.0')).toEqual({ t: 'prime', chem: 'CL', ml: 50, sec: 15 });
  expect(P('CFG,10.0,8.25,5.00,1.00,3.00,7.20,7.80')).toEqual({ t: 'cfg', s: { poolGal: 10, clPct: 8.25, acidPct: 5, clMin: 1, clMax: 3, phMin: 7.2, phMax: 7.8 } });
  expect(P('OK,SET,10.0,8.25,5.00,1.00,3.00,7.20,7.80').t).toBe('okset');
  expect(P('ERR,SET,CL_RANGE')).toEqual({ t: 'err', what: 'SET', reason: 'CL_RANGE' });
  expect(P('ALERT,PH_LOW')).toEqual({ t: 'alert', name: 'PH_LOW', on: true });
  expect(P('CLEAR,ACID_LOCKOUT')).toEqual({ t: 'alert', name: 'ACID_LOCKOUT', on: false });
  expect(P('OK,STOP').t).toBe('okstop'); expect(P('OK,START').t).toBe('okstart'); expect(P('PONG').t).toBe('pong');
  expect(P('CAL,OK,7,1503.2')).toEqual({ t: 'cal', kind: 'ok', point: 7, mv: 1503.2 });
  expect(P('CAL,WARN,READING_STILL_MOVING').t).toBe('cal');
  expect(P('CAL,RESET')).toEqual({ t: 'cal', kind: 'reset' }); expect(P('CAL,ATC,ON')).toEqual({ t: 'cal', kind: 'atc', detail: 'ON' });
});

// The exact lines firmware/test/firmware_test.cpp sees the sketch print.
test('parses the manual dose and chlorine calibration replies', () => {
  expect(P('MDOSE,CL,1.0,0.3')).toEqual({ t: 'mdose', chem: 'CL', ml: 1, sec: 0.3 });
  expect(P('ERR,MDOSE,CL_TOO_HIGH')).toEqual({ t: 'err', what: 'MDOSE', reason: 'CL_TOO_HIGH' });
  expect(P('CALCL,OK,0.50')).toEqual({ t: 'calcl', kind: 'ok', offset: 0.5 });
  expect(P('CALCL,OK,-0.80')).toEqual({ t: 'calcl', kind: 'ok', offset: -0.8 });
  expect(P('CALCL,RESET')).toEqual({ t: 'calcl', kind: 'reset' });
  for (const l of ['CALCL,OK', 'CALCL,OK,x', 'MDOSE,CL,1.0']) expect(P(l).t).toBe('unknown');
});

test('garbage from lost bytes is ignored, not guessed', () => {
  for (const l of ['DAT,2,7,80', 'DATA,2.0,7.5', 'DOSE,ACID,x,3', 'ALERT,BOGUS', 'OK+CONN', '', 'DATA,2,7.5,80,9'])
    expect(P(l).t).toBe('unknown');
});

test('line buffer joins 20 byte chunks and handles CRLF', () => {
  const b = new LineBuffer();
  expect(b.push('DATA,2.05,7.5')).toEqual([]);
  expect(b.push('1,82.3\r\nDOSE,AC')).toEqual(['DATA,2.05,7.51,82.3']);
  expect(b.push('ID,12.3,3.7\r\n')).toEqual(['DOSE,ACID,12.3,3.7']);
});

test('commands match the firmware syntax', () => {
  expect(cmd.set({ poolGal: 10, clPct: 8.25, acidPct: 5, clMin: 1, clMax: 3, phMin: 7.2, phMax: 7.8 })).toBe('SET,10,8.25,5,1,3,7.2,7.8\n');
  expect(cmd.set({ poolGal: 20000, clPct: 12.5, acidPct: 31.45, clMin: 1.5, clMax: 2.5, phMin: 7.2, phMax: 7.8 })).toBe('SET,20000,12.5,31.45,1.5,2.5,7.2,7.8\n');
  expect(cmd.prime('ACID', 12.5)).toBe('PRIME,ACID,12.5\n'); expect(cmd.atc(false)).toBe('ATC0\n');
  expect(cmd.mdose('CL', 1)).toBe('MDOSE,CL,1\n'); expect(cmd.mdose('ACID', 2.5)).toBe('MDOSE,ACID,2.5\n');
  expect(cmd.calCl(2)).toBe('CALCL,2\n'); expect(cmd.calCl(1.25)).toBe('CALCL,1.25\n'); expect(cmd.clReset()).toBe('CLRESET\n');
});

function fakeLink(onWrite: (t: string, emit: (l: string) => void) => void, up = true): BleLink & { sent: string[]; emit: (l: string) => void } {
  const hs = new Set<(l: string) => void>(); const sent: string[] = [];
  const emit = (l: string) => hs.forEach(h => h(l));
  return { sent, emit, isConnected: () => up, onLine: h => { hs.add(h); return () => hs.delete(h); }, async write(t) { sent.push(t); onWrite(t, emit); } };
}
/** Shortens the client's reply timeouts so tests run fast. */
const fastTimeouts = (c: FirmwareClient, ms: number) => { const o = (c as any).send; (c as any).send = function (this: unknown, t: string, m: unknown, _ms: number, r?: number) { return o.call(this, t, m, ms, r); }; };

test('client: set retries when the first reply is lost, then succeeds', async () => {
  let n = 0;
  const link = fakeLink((t, emit) => { if (t.startsWith('SET')) { n++; if (n === 2) setTimeout(() => emit('OK,SET,10.0,8.25,5.00,1.00,3.00,7.20,7.80'), 5); } });
  const c = new FirmwareClient(link); c.attach(); fastTimeouts(c, 60);
  const e = await c.set({ poolGal: 10, clPct: 8.25, acidPct: 5, clMin: 1, clMax: 3, phMin: 7.2, phMax: 7.8 });
  expect(e.t).toBe('okset'); expect(link.sent.filter(s => s.startsWith('SET')).length).toBe(2);
});

test('client: refusal comes back as err; no reply is NoReply; down link is LinkDown', async () => {
  const link = fakeLink((t, emit) => { if (t.startsWith('PRIME')) emit('ERR,PRIME,PUMP_BUSY'); });
  const c = new FirmwareClient(link); c.attach();
  expect(await c.prime('CL', 5)).toEqual({ t: 'err', what: 'PRIME', reason: 'PUMP_BUSY' });
  const silent = new FirmwareClient(fakeLink(() => {})); silent.attach(); fastTimeouts(silent, 30);
  await expect(silent.ping()).rejects.toBeInstanceOf(NoReply);
  await expect(new FirmwareClient(fakeLink(() => {}, false)).ping()).rejects.toBeInstanceOf(LinkDown);
});

test('client: a manual dose is never resent when its reply is lost', async () => {
  const link = fakeLink(() => {});
  const c = new FirmwareClient(link); c.attach(); fastTimeouts(c, 30);
  await expect(c.mdose('CL', 1)).rejects.toBeInstanceOf(NoReply);
  expect(link.sent).toEqual(['MDOSE,CL,1\n']);
});

test('store: manual doses, primes and automatic doses are told apart, also in an old save', () => {
  const s = new FirmwareStore(() => 0);
  s.handle(P('DOSE,CL,5.0,1.5')); s.handle(P('MDOSE,CL,1.0,0.3')); s.handle(P('PRIME,ACID,10.0,3.0'));
  expect(s.state.doses.map(d => [d.kind, d.manual])).toEqual([['auto', false], ['manual', true], ['prime', true]]);
  expect(s.state.pumpedMl).toEqual({ CL: 6, ACID: 10 });
  const old = JSON.parse(s.toJSON());
  // Saves from before MDOSE had only DOSE and PRIME, and no kind.
  old.doses = old.doses.filter((d: { kind: string }) => d.kind !== 'manual').map(({ kind: _k, ...d }: { kind: string }) => d);
  const s2 = new FirmwareStore(() => 0); s2.hydrate(JSON.stringify(old));
  expect(s2.state.doses.map(d => d.kind)).toEqual(['auto', 'prime']);
});

test('store: readings, doses, alerts, supply', () => {
  let t = 1_000_000; const s = new FirmwareStore(() => t);
  s.handle(P('DATA,1.2,7.9,81.0')); expect(s.state.latest).toMatchObject({ fc: 1.2, ph: 7.9, tempF: 81 });
  t += 1000; s.handle(P('ALERT,PH_LOW')); expect(s.state.alertsActive.PH_LOW).toBeTruthy();
  t += 1000; s.handle(P('DOSE,ACID,12.3,3.7'));
  expect(s.state.doses[0]).toMatchObject({ chem: 'ACID', ml: 12.3, manual: false, fcBefore: 1.2, phBefore: 7.9 });
  expect(s.state.pumpedMl.ACID).toBeCloseTo(12.3);
  t += 70_000; s.handle(P('DATA,1.3,7.6,81.0')); expect(s.state.doses[0].phAfter).toBe(7.6);
  t += 1000; s.handle(P('CLEAR,PH_LOW')); expect(s.state.alertsActive.PH_LOW).toBeUndefined(); expect(s.state.alertHistory.length).toBe(1);
  s.handle(P('PRIME,CL,50.0,15.0')); expect(s.state.doses[1].manual).toBe(true);
  s.markRefilled('ACID'); expect(s.state.pumpedMl.ACID).toBe(0);
  s.handle(P('OK,STOP')); expect(s.state.paused).toBe(true);
  const j = s.toJSON(); const s2 = new FirmwareStore(() => t); s2.hydrate(j); expect(s2.state.doses.length).toBe(2);
  expect(s2.state.link).toBe('disconnected');
});

test('store: 24 h trim and NA readings', () => {
  let t = 0; const s = new FirmwareStore(() => t);
  s.handle(P('DATA,NA,NA,NA')); expect(s.state.latest).toMatchObject({ fc: null });
  t += 25 * 3600_000; s.handle(P('DATA,2,7.5,80')); expect(s.state.readings.length).toBe(1);
});

test('store: sensor and range alerts follow the readings, so a reconnect cannot leave a stale one', () => {
  let t = 0; const s = new FirmwareStore(() => t);
  s.handle(P('CFG,10.0,8.25,5.00,1.50,2.50,7.20,7.80'));
  t += 15_000; s.handle(P('DATA,NA,6.9,80'));
  expect(Object.keys(s.state.alertsActive).sort()).toEqual(['CL_SENSOR', 'PH_LOW']);
  // The phone was away while both problems ended; the firmware never repeats CLEAR, but the next DATA shows it.
  t += 600_000; s.handle(P('DATA,2.0,7.4,80'));
  expect(s.state.alertsActive).toEqual({});
  expect(s.state.alertHistory.map(a => a.name).sort()).toEqual(['CL_SENSOR', 'PH_LOW']);
});

test('store: START and SET clear lockouts like the firmware; a reboot ends open alerts and unpauses', () => {
  let t = 0; const s = new FirmwareStore(() => t);
  s.handle(P('ALERT,ACID_LOCKOUT')); s.handle(P('OK,STOP'));
  t += 1; s.handle(P('OK,START'));
  expect(s.state.alertsActive.ACID_LOCKOUT).toBeUndefined(); expect(s.state.paused).toBe(false);
  s.handle(P('ALERT,CL_LOCKOUT')); s.handle(P('OK,SET,10,8.25,5,1,3,7.2,7.8'));
  expect(s.state.alertsActive.CL_LOCKOUT).toBeUndefined();
  s.handle(P('ALERT,TEMP_SENSOR')); s.handle(P('OK,STOP')); s.handle(P('READY'));
  expect(s.state.alertsActive).toEqual({}); expect(s.state.paused).toBe(false);
});

test('store: GET with no settings opens NO_SETTINGS; CFG closes it', () => {
  const s = new FirmwareStore(() => 0);
  s.handle(P('ERR,GET,NO_SETTINGS')); expect(s.state.alertsActive.NO_SETTINGS).toBeTruthy(); expect(s.state.settings).toBeNull();
  s.handle(P('CFG,10,8.25,5,1,3,7.2,7.8')); expect(s.state.alertsActive.NO_SETTINGS).toBeUndefined();
});

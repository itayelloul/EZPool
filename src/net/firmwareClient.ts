/**
 * Talks to the Bluetooth controller through any line transport (BleLink). One command in flight at a time, so replies
 * cannot be mixed up. The firmware is the authority: every method returns its answer (or err) for the screen to show.
 */
import { parseFirmwareLine, cmd, type FwEvent, type FwSettings, type FwChem } from './firmwareProtocol';

export interface BleLink {
  isConnected(): boolean;
  write(text: string): Promise<void>;
  onLine(handler: (line: string) => void): () => void;
}
export class LinkDown extends Error {}
export class NoReply extends Error {}

export class FirmwareClient {
  private listeners = new Set<(e: FwEvent) => void>();
  private waiters: { match: (e: FwEvent) => boolean; resolve: (e: FwEvent) => void }[] = [];
  private chain: Promise<unknown> = Promise.resolve();
  private unsub: (() => void) | null = null;

  constructor(private link: BleLink) {}

  /** Start listening. Safe to call again. */
  attach() {
    this.unsub?.();
    this.unsub = this.link.onLine(line => {
      const e = parseFirmwareLine(line);
      if (e.t === 'unknown') return;
      this.waiters = this.waiters.filter(w => { if (w.match(e)) { w.resolve(e); return false; } return true; });
      this.listeners.forEach(l => l(e));
    });
  }
  detach() { this.unsub?.(); this.unsub = null; }
  onEvent(l: (e: FwEvent) => void) { this.listeners.add(l); return () => { this.listeners.delete(l); }; }
  connected() { return this.link.isConnected(); }

  private waitFor(match: (e: FwEvent) => boolean, ms: number): Promise<FwEvent> {
    return new Promise((resolve, reject) => {
      const w = { match, resolve: (e: FwEvent) => { clearTimeout(t); resolve(e); } };
      const t = setTimeout(() => { this.waiters = this.waiters.filter(x => x !== w); reject(new NoReply('no reply')); }, ms);
      this.waiters.push(w);
    });
  }
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => undefined);
    return p;
  }
  private async send(text: string, match: (e: FwEvent) => boolean, ms: number, retries = 0): Promise<FwEvent> {
    if (!this.link.isConnected()) throw new LinkDown('Bluetooth link is not connected');
    for (let i = 0; ; i++) {
      const wait = this.waitFor(match, ms);
      try { await this.link.write(text); } catch (e) { wait.catch(() => undefined); throw new LinkDown(String(e)); }
      try { return await wait; } catch (e) { if (i >= retries) throw e; }
    }
  }

  ping() { return this.run(() => this.send(cmd.ping(), e => e.t === 'pong', 1500)); }
  get() { return this.run(() => this.send(cmd.get(), e => e.t === 'cfg' || (e.t === 'err' && e.what === 'GET'), 2000, 1)); }
  /** The firmware asks for SET to be resent if no OK,SET or ERR,SET arrives within 2 s (Bluetooth bytes can be lost). */
  set(s: FwSettings) { return this.run(() => this.send(cmd.set(s), e => e.t === 'okset' || (e.t === 'err' && e.what === 'SET'), 2000, 2)); }
  stop() { return this.run(() => this.send(cmd.stop(), e => e.t === 'okstop', 2000, 1)); }
  start() { return this.run(() => this.send(cmd.start(), e => e.t === 'okstart', 2000, 1)); }
  prime(chem: FwChem, sec: number) {
    return this.run(() => this.send(cmd.prime(chem, sec), e => e.t === 'prime' || (e.t === 'err' && e.what === 'PRIME'), 2500));
  }
  /** Never resent: a lost reply does not mean the dose did not run (the firmware header says so too). */
  mdose(chem: FwChem, ml: number) {
    return this.run(() => this.send(cmd.mdose(chem, ml), e => e.t === 'mdose' || (e.t === 'err' && e.what === 'MDOSE'), 2500));
  }
  /** Safe to resend: the firmware works the offset out from the raw sensor value, so a repeat gives the same answer. */
  calCl(ppm: number) {
    return this.run(() => this.send(cmd.calCl(ppm), e => (e.t === 'calcl' && e.kind === 'ok') || (e.t === 'err' && e.what === 'CALCL'), 2000, 1));
  }
  clReset() { return this.run(() => this.send(cmd.clReset(), e => e.t === 'calcl' && e.kind === 'reset', 2000, 1)); }
  /** Probe must be in the buffer. The firmware averages for about 2 s, then replies CAL,OK or ERR,CAL. */
  capture(point: 7 | 4) {
    return this.run(() => this.send(point === 7 ? cmd.cal7() : cmd.cal4(),
      e => (e.t === 'cal' && e.kind === 'ok') || (e.t === 'err' && e.what === 'CAL'), 5000));
  }
  phReset() { return this.run(() => this.send(cmd.phReset(), e => e.t === 'cal' && e.kind === 'reset', 2000, 1)); }
  atc(on: boolean) { return this.run(() => this.send(cmd.atc(on), e => e.t === 'cal' && e.kind === 'atc', 2000, 1)); }
}

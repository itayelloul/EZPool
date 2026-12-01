/**
 * Turns Bluetooth firmware events into the history the screens need. Kept on the phone: in the Bluetooth build there
 * is no cloud, so the app only knows what arrived while it was connected.
 */
import type { FwAlertName, FwChem, FwEvent, FwSettings } from './firmwareProtocol';

export interface ReadingRec { sampleTs: number; fc: number | null; ph: number | null; tempF: number | null }
/** auto: the firmware decided; manual: the owner's checked MDOSE; prime: filling a tube, no checks. */
export type DoseKind = 'auto' | 'manual' | 'prime';
export interface DoseRec {
  id: string; ts: number; chem: FwChem; ml: number; sec: number; manual: boolean; kind: DoseKind;
  fcBefore: number | null; phBefore: number | null; fcAfter?: number | null; phAfter?: number | null;
}
export interface AlertRec { id: string; name: FwAlertName; startTs: number; endTs?: number }
export type LinkState = 'disconnected' | 'connecting' | 'connected';

export interface StoreState {
  link: LinkState;
  /** Why the last connection attempt failed, in plain words. */
  linkError: string | null;
  /** Time of the last line of any kind from the controller. */
  lastSeenMs: number | null;
  latest: ReadingRec | null;
  /** Newest last; every reading from the last 24 h. */
  readings: ReadingRec[];
  /** Newest last. */
  doses: DoseRec[];
  alertsActive: Partial<Record<FwAlertName, AlertRec>>;
  /** Ended alerts, newest last. */
  alertHistory: AlertRec[];
  settings: FwSettings | null;
  /** The firmware does not report pause; null until the app sends STOP or START, or sees a reboot. */
  paused: boolean | null;
  /** Volume pumped since the owner last tapped "I refilled". */
  pumpedMl: { CL: number; ACID: number };
  lastError: string | null;
}

export const MAX_READINGS = 6000; // 24 h at one reading per 15 s is 5,760
export const KEEP_MS = 24 * 3600_000;
const AFTER_DELAY_MS = 60_000; // the firmware's MIX_WAIT_MS (60 s in the demo build)

/** Alerts the firmware re-evaluates on every reading, so the app can derive them from DATA after a reconnect. */
function derivedAlerts(r: ReadingRec, s: FwSettings | null): Partial<Record<FwAlertName, boolean>> {
  const phOk = r.ph != null && r.ph > 0 && r.ph < 14;
  const out: Partial<Record<FwAlertName, boolean>> = { PH_SENSOR: !phOk, CL_SENSOR: r.fc == null, TEMP_SENSOR: r.tempF == null };
  if (s) {
    if (phOk) out.PH_LOW = r.ph! < s.phMin;
    if (r.fc != null) out.CL_HIGH = r.fc > s.clMax;
  }
  return out;
}

export class FirmwareStore {
  private s: StoreState = {
    link: 'disconnected', linkError: null, lastSeenMs: null, latest: null, readings: [], doses: [], alertsActive: {},
    alertHistory: [], settings: null, paused: null, pumpedMl: { CL: 0, ACID: 0 }, lastError: null,
  };
  private subs = new Set<(s: StoreState) => void>();
  private seq = 0;
  constructor(private now: () => number = Date.now) {}

  get state() { return this.s; }
  subscribe(fn: (s: StoreState) => void) { this.subs.add(fn); return () => { this.subs.delete(fn); }; }
  private set(patch: Partial<StoreState>) { this.s = { ...this.s, ...patch }; this.subs.forEach(f => f(this.s)); }

  setLink(link: LinkState, linkError: string | null = null) { this.set({ link, linkError }); }
  markRefilled(chem: FwChem) { this.set({ pumpedMl: { ...this.s.pumpedMl, [chem]: 0 } }); }

  /** Opens or ends alerts in a copy of the active map, moving ended ones to history. */
  private applyAlerts(changes: Partial<Record<FwAlertName, boolean>>, t: number, patch: Partial<StoreState>) {
    const active = { ...(patch.alertsActive ?? this.s.alertsActive) };
    let history = patch.alertHistory ?? this.s.alertHistory;
    for (const [name, on] of Object.entries(changes) as [FwAlertName, boolean][]) {
      if (on && !active[name]) active[name] = { id: `a${t}-${this.seq++}`, name, startTs: t };
      else if (!on && active[name]) {
        history = [...history, { ...active[name]!, endTs: t }].slice(-200);
        delete active[name];
      }
    }
    patch.alertsActive = active;
    patch.alertHistory = history;
  }

  handle(e: FwEvent) {
    const t = this.now();
    if (e.t === 'unknown') return;
    const patch: Partial<StoreState> = { lastSeenMs: t };
    switch (e.t) {
      case 'data': {
        const r: ReadingRec = { sampleTs: t, fc: e.cl, ph: e.ph, tempF: e.tempF };
        const cutoff = t - KEEP_MS;
        let readings = [...this.s.readings, r].filter(x => x.sampleTs >= cutoff);
        if (readings.length > MAX_READINGS) readings = readings.slice(-MAX_READINGS);
        // Fill "after" values on doses old enough for the water to have mixed.
        const doses = this.s.doses.map(d => (d.fcAfter === undefined && t - d.ts >= AFTER_DELAY_MS ? { ...d, fcAfter: r.fc, phAfter: r.ph } : d));
        Object.assign(patch, { latest: r, readings, doses });
        this.applyAlerts(derivedAlerts(r, this.s.settings), t, patch);
        break;
      }
      case 'dose': case 'prime': case 'mdose': {
        const kind: DoseKind = e.t === 'dose' ? 'auto' : e.t === 'prime' ? 'prime' : 'manual';
        const d: DoseRec = {
          id: `d${t}-${this.seq++}`, ts: t, chem: e.chem, ml: e.ml, sec: e.sec, manual: kind !== 'auto', kind,
          fcBefore: this.s.latest?.fc ?? null, phBefore: this.s.latest?.ph ?? null,
        };
        patch.doses = [...this.s.doses, d].slice(-500);
        patch.pumpedMl = { ...this.s.pumpedMl, [e.chem]: this.s.pumpedMl[e.chem] + e.ml };
        break;
      }
      case 'cfg': case 'okset':
        patch.settings = e.s;
        // SET clears both lockouts on the firmware.
        this.applyAlerts(e.t === 'okset' ? { NO_SETTINGS: false, ACID_LOCKOUT: false, CL_LOCKOUT: false } : { NO_SETTINGS: false }, t, patch);
        break;
      case 'okstop': patch.paused = true; break;
      case 'okstart':
        patch.paused = false;
        this.applyAlerts({ ACID_LOCKOUT: false, CL_LOCKOUT: false }, t, patch);
        break;
      case 'err':
        patch.lastError = `${e.what}: ${e.reason}`;
        if (e.what === 'GET' && e.reason === 'NO_SETTINGS') {
          patch.settings = null;
          this.applyAlerts({ NO_SETTINGS: true }, t, patch);
        }
        break;
      case 'alert': this.applyAlerts({ [e.name]: e.on }, t, patch); break;
      case 'ready': {
        // The Uno rebooted: it starts unpaused with no lockouts and re-sends whatever alerts still apply.
        const ended = Object.fromEntries(Object.keys(this.s.alertsActive).map(k => [k, false]));
        this.applyAlerts(ended, t, patch);
        patch.paused = false;
        break;
      }
      default: break; // pong, cal, calcl: nothing stored
    }
    this.set(patch);
  }

  /** Persist and restore (the caller writes the string to AsyncStorage). */
  toJSON() { return JSON.stringify({ ...this.s, link: 'disconnected', linkError: null }); }
  hydrate(json: string) {
    try {
      const saved = JSON.parse(json) as Partial<StoreState>;
      // Saves from before MDOSE existed: every manual record was a prime.
      const doses = saved.doses?.map(d => (d.kind ? d : { ...d, kind: d.manual ? 'prime' as const : 'auto' as const }));
      this.s = { ...this.s, ...saved, ...(doses ? { doses } : {}), link: 'disconnected', linkError: null };
      this.subs.forEach(f => f(this.s));
    } catch { /* a corrupt save must never block the app */ }
  }
}

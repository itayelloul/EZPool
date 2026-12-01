/**
 * LocalDevice over the Bluetooth link. The phone has to be connected, so within range of the controller, and nobody
 * can reach it remotely (constraint 8).
 *
 * dose() is the firmware's MDOSE, which runs the same checks as an automatic dose; priming (PRIME, no checks) is a
 * separate, clearly labelled service action. pH calibration maps onto CAL7 / CAL4, which save each point at once;
 * chlorine calibration is a one-point offset from the owner's test kit (CALCL).
 */
import type { Chem } from '../data/types';
import type { BleController } from './bleController';
import { LinkDown, NoReply } from './firmwareClient';
import { LocalUnreachable, type LocalDevice, type LocalResult, type LocalStatus, type PhCalStep } from './local';

export interface BleLocalDevice extends LocalDevice {
  readonly kind: 'bluetooth';
  /** Runs one pump for sec seconds to fill its tube. The firmware only refuses if a pump is already running. */
  prime(chem: Chem, sec: number): Promise<LocalResult>;
  /** Removes the chlorine offset (CLRESET), back to the sensor's factory calibration. */
  resetFc(): Promise<LocalResult>;
}

const ok = (extra: Partial<LocalResult> = {}): LocalResult => ({ accepted: true, reasons: [], ...extra });
const no = (...reasons: string[]): LocalResult => ({ accepted: false, reasons });
const reasonCode = (firmwareReason: string) => firmwareReason.toLowerCase();

const WARN_TEXT: Record<string, string> = {
  READING_STILL_MOVING: 'The reading was still moving while it was captured. If the result looks off, capture again once it settles.',
  OUTSIDE_EXPECTED_RANGE: 'The probe voltage was outside the usual range for this buffer. Check the buffer; the probe may be worn.',
};

export function createBleLocalDevice(ctl: Pick<BleController, 'client' | 'store' | 'updatePhone'>, now: () => number = Date.now): BleLocalDevice {
  const { client, store } = ctl;
  let calStep: PhCalStep | null = null;
  let pausedForCal = false;
  const captured: { v7?: number; v4?: number } = {};

  /** Runs a firmware command; a dropped link or a lost reply means the controller did not answer. */
  async function talk<T>(fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } catch (e) {
      if (e instanceof LinkDown) throw new LocalUnreachable('Not connected to the controller over Bluetooth.');
      if (e instanceof NoReply) throw new LocalUnreachable('The controller did not answer over Bluetooth.');
      throw e;
    }
  }

  async function resumeAfterCal() {
    if (!pausedForCal) return;
    pausedForCal = false;
    await talk(() => client.start());
  }

  async function capture(point: 7 | 4): Promise<LocalResult> {
    const warnings: string[] = [];
    const off = client.onEvent(e => { if (e.t === 'cal' && e.kind === 'warn' && e.detail) warnings.push(e.detail); });
    try {
      const r = await talk(() => client.capture(point));
      if (r.t === 'err') return no(reasonCode(r.reason));
      if (r.t !== 'cal' || r.mv == null) return no('no_reply');
      captured[point === 7 ? 'v7' : 'v4'] = r.mv;
      const message = warnings.map(w => WARN_TEXT[w] ?? `The controller warned: ${w}.`).join(' ') || undefined;
      return ok(point === 7 ? { v7: r.mv, message } : { v4: r.mv, message });
    } finally { off(); }
  }

  return {
    kind: 'bluetooth',

    async status(): Promise<LocalStatus> {
      if (!client.connected()) throw new LocalUnreachable('Not connected to the controller over Bluetooth.');
      const s = store.state;
      const locked = !!(s.alertsActive.ACID_LOCKOUT || s.alertsActive.CL_LOCKOUT);
      return {
        fc: s.latest?.fc ?? null, ph: s.latest?.ph ?? null, tempF: s.latest?.tempF ?? null,
        phMv: null, // the firmware does not report probe voltage; CAL7 / CAL4 check it themselves
        flowOk: true, dosingState: s.paused ? 'paused' : locked ? 'blocked' : 'running', phCalStep: calStep,
      };
    },

    async dose({ chem, ml }) {
      const fw = chem === 'chlorine' ? 'CL' : 'ACID';
      const r = await talk(() => client.mdose(fw, ml));
      if (r.t === 'err') return no(reasonCode(r.reason));
      if (r.t !== 'mdose') return no('no_reply');
      return ok({ message: `Dosing ${r.ml.toFixed(1)} mL of ${chem} (the pump runs ${r.sec.toFixed(1)} s).` });
    },

    async calFc(req) {
      if (req.mode !== 'onepoint') return no('firmware_one_point_only');
      const r = await talk(() => client.calCl(req.test));
      if (r.t === 'err') return no(reasonCode(r.reason));
      if (r.t !== 'calcl' || r.offset == null) return no('no_reply');
      const offset = r.offset;
      ctl.updatePhone(p => ({ ...p, lastCalibrationFc: now(), fcOffsetPpm: offset }));
      const sign = offset >= 0 ? '+' : '−';
      return ok({ o: offset, message: `The chlorine sensor now reads ${req.test.toFixed(1)} ppm (correction ${sign}${Math.abs(offset).toFixed(2)} ppm).` });
    },

    async resetFc() {
      const r = await talk(() => client.clReset());
      if (r.t !== 'calcl') return no('no_reply');
      ctl.updatePhone(p => ({ ...p, lastCalibrationFc: now(), fcOffsetPpm: 0 }));
      return ok({ o: 0, message: 'Chlorine correction removed. The sensor uses its factory calibration.' });
    },

    async calPh(req): Promise<LocalResult> {
      if (req.step === 'onepoint') return no('firmware_ph_needs_buffers');
      switch (req.step) {
        case 'enter': {
          // Pause dosing so a probe sitting in buffer or rinse water cannot trigger an acid dose.
          if (store.state.paused !== true) {
            const r = await talk(() => client.stop());
            if (r.t !== 'okstop') return no('no_reply');
            pausedForCal = true;
          }
          delete captured.v7; delete captured.v4;
          calStep = 'enter';
          return ok();
        }
        case 'buffer7': case 'buffer4':
          calStep = req.step;
          return req.capture ? capture(req.step === 'buffer7' ? 7 : 4) : ok();
        case 'save': {
          if (captured.v7 == null || captured.v4 == null) return no('calibration_incomplete');
          await resumeAfterCal();
          calStep = null;
          ctl.updatePhone(p => ({ ...p, lastCalibrationPh: now() }));
          return ok({ v7: captured.v7, v4: captured.v4 });
        }
        case 'cancel':
          calStep = null;
          await resumeAfterCal();
          return ok();
      }
    },

    async prime(chem, sec) {
      const r = await talk(() => client.prime(chem === 'chlorine' ? 'CL' : 'ACID', sec));
      if (r.t === 'err') return no(reasonCode(r.reason));
      if (r.t !== 'prime') return no('no_reply');
      return ok({ message: `Running the ${chem} pump for ${r.sec.toFixed(1)} s (about ${Math.round(r.ml)} mL).` });
    },
  };
}

/**
 * Mock controller LAN API over the mock data, so Add Test, Calibration and manual dose work in the demo.
 * It plays the firmware's part: it re-checks every safety rule before a manual dose, exactly as the device must.
 */
import {
  DAY, MIN, SPEC, chlorineDoseMl, defaultPumpGpm, fcRiseFromMl, mixingTimeMin, classifyPhBuffer, pendingPpm, phFromVoltage,
} from '../lib/formulas';
import type { MockDb } from '../data/mock/generate';
import type { createMockSource } from '../data/mock/mockSource';
import { LocalUnreachable, type LocalDevice, type LocalResult, type LocalStatus, type PhCalStep } from './local';

/** Probe voltage for a pH with the DFRobot_PH defaults (inverse of phFromVoltage). */
export const mvForPh = (ph: number) => 1500 + ((7 - ph) * 532) / 3;
const BUFFER_MV = { buffer7: 1508, buffer4: 2027 } as const;
const SETTLE_MS = 6000;

export function createMockLocalDevice(
  source: ReturnType<typeof createMockSource>, opts: { now?: () => number; latencyMs?: number } = {},
) {
  const now = opts.now ?? Date.now;
  let reachable = true;
  const watchers = new Set<() => void>();
  let calStep: PhCalStep | null = null;
  let stepAt = 0;
  const captured: { v7?: number; v4?: number } = {};
  let fcCal = { m: 1, o: 0 };
  const latencyMs = opts.latencyMs ?? 120; // simulated LAN round trip
  const latency = () => (latencyMs > 0 ? new Promise(r => setTimeout(r, latencyMs)) : Promise.resolve());
  const guard = async () => { await latency(); if (!reachable) throw new LocalUnreachable(); };
  const ok = (extra: Partial<LocalResult> = {}): LocalResult => ({ accepted: true, reasons: [], ...extra });
  const no = (...reasons: string[]): LocalResult => ({ accepted: false, reasons });
  const db = (): MockDb => source.db;
  const last = () => db().readings[db().readings.length - 1];

  function probeMv(): number | null {
    const r = last();
    const base = r ? mvForPh(r.ph) : null;
    if (calStep !== 'buffer7' && calStep !== 'buffer4') return base == null ? null : Math.round(base);
    // Exponential settle from the pool reading toward the buffer voltage, plus 1 mV of noise.
    const target = BUFFER_MV[calStep];
    const k = Math.min(1, (now() - stepAt) / SETTLE_MS);
    const from = base ?? 1500;
    return Math.round(target + (from - target) * (1 - k) ** 3 + (Math.random() - 0.5) * 2);
  }

  const device: LocalDevice & {
    setReachable(v: boolean): void; readonly reachable: boolean; onReachableChange(cb: () => void): () => void;
  } = {
    get reachable() { return reachable; },
    setReachable(v: boolean) { reachable = v; watchers.forEach(w => w()); },
    onReachableChange(cb) { watchers.add(cb); return () => { watchers.delete(cb); }; },

    async status(): Promise<LocalStatus> {
      await guard();
      const r = last();
      const { status } = db().device;
      return {
        fc: r ? r.fc * fcCal.m + fcCal.o : null, ph: r?.ph ?? null, phMv: probeMv(), tempF: r?.tempF ?? null,
        flowOk: status.flowOk, dosingState: status.dosingState, phCalStep: calStep,
      };
    },

    async dose({ chem, ml }) {
      await guard();
      const d = db();
      const t = now();
      const { settings, status } = d.device;
      const reasons: string[] = [];
      if (!status.flowOk) reasons.push('skipped_no_flow');
      if (settings.pausedDosing) reasons.push('skipped_paused');
      const other = chem === 'chlorine' ? 'acid' : 'chlorine';
      const lastOther = [...d.doses].reverse().find(x => x.chem === other && x.status === 'done');
      if (lastOther && t - lastOther.ts < SPEC.dosingSeparationMin * MIN) reasons.push('skipped_30min_gap');
      if (chem === 'chlorine') {
        const T = mixingTimeMin(settings.poolGal, settings.pumpGpm ?? defaultPumpGpm(settings.poolGal));
        const recent = d.doses.filter(x => x.chem === 'chlorine' && x.status === 'done' && t - x.ts < DAY)
          .map(x => ({ tMs: x.ts, deltaPpm: fcRiseFromMl(x.ml, settings.poolGal, SPEC.chlorineStrengthFreshPct) }));
        const fc = last()?.fc ?? 0;
        const delta = fcRiseFromMl(ml, settings.poolGal, SPEC.chlorineStrengthFreshPct);
        if (fc + pendingPpm(recent, t, T) + delta > SPEC.fcOverdoseLimitPpm) reasons.push('skipped_would_exceed_fc_10');
        const today = d.doses.filter(x => x.chem === 'chlorine' && x.status === 'done' && new Date(x.ts).toDateString() === new Date(t).toDateString())
          .reduce((s, x) => s + x.ml, 0);
        if (today + ml > settings.dailyChlorineLimitMl) reasons.push('skipped_daily_limit');
      }
      if (ml <= 0 || ml > chlorineDoseMl(SPEC.fcOverdoseLimitPpm, settings.poolGal, SPEC.chlorineStrengthFreshPct)) reasons.push('invalid_volume');
      if (reasons.length) return no(...reasons);
      const r = last();
      source.deviceUpdate(m => {
        m.doses.push({
          id: `manual-${t}`, ts: t, chem, ml: Math.round(ml), status: 'done', reason: 'manual_owner', manual: true,
          fcBefore: r?.fc, phBefore: r?.ph,
        });
        m.device.supply[chem].pumpedSinceRefillMl += Math.round(ml);
      });
      return ok({ message: `Dosing ${Math.round(ml)} mL of ${chem}.` });
    },

    async calPh(req) {
      await guard();
      if (req.step === 'onepoint') {
        source.deviceUpdate(m => { m.device.status.lastCalibrationPh = now(); });
        return ok({ message: `pH offset set from your test (${req.test.toFixed(2)}).` });
      }
      if (req.step === 'enter') { calStep = 'enter'; return ok(); }
      if (req.step === 'cancel') { calStep = null; return ok(); }
      if (req.step === 'buffer7' || req.step === 'buffer4') {
        if ('capture' in req && req.capture) {
          if (calStep !== req.step) return no('wrong_step');
          const v = probeMv()!;
          // The device is the authority on buffer match and stability too.
          if (classifyPhBuffer(v) !== (req.step === 'buffer7' ? 7 : 4)) return no('buffer_mismatch');
          if (now() - stepAt < SETTLE_MS) return no('not_stable');
          if (req.step === 'buffer7') captured.v7 = v; else captured.v4 = v;
          return ok(req.step === 'buffer7' ? { v7: v } : { v4: v });
        }
        calStep = req.step; stepAt = now();
        return ok();
      }
      // save
      if (captured.v7 == null || captured.v4 == null) return no('calibration_incomplete');
      const { v7, v4 } = captured;
      calStep = null;
      source.deviceUpdate(m => { m.device.status.lastCalibrationPh = now(); });
      return ok({ v7, v4, message: `Saved. Buffer 7 reads ${phFromVoltage(v7, v7, v4).toFixed(2)}.` });
    },

    async calFc(req) {
      await guard();
      const r = last();
      if (req.mode === 'onepoint') {
        if (!r) return no('no_reading');
        fcCal = { m: fcCal.m, o: fcCal.o + (req.test - (r.fc * fcCal.m + fcCal.o)) };
      } else {
        return no('twopoint_needs_reference_readings');
      }
      source.deviceUpdate(m => { m.device.status.lastCalibrationFc = now(); });
      return ok({ m: fcCal.m, o: fcCal.o });
    },

    async setLocation() {
      await guard();
      return ok({ message: 'Saved on the device.' });
    },
  };
  return device;
}

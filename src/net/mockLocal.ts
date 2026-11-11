/**
 * Mock controller LAN API over the mock data, so Add Test, Calibration and manual dose work in the demo.
 * It plays the firmware's part: it re-checks every safety rule before a manual dose, judges the pH buffers, computes
 * the electrode slope, and corrects its own readings to match an owner test, exactly as the device must.
 */
import { DAY, MIN, SPEC } from '../lib/formulas';
import {
  chlorineDoseMl, classifyPhBuffer, defaultPumpGpm, fcRiseFromMl, mixingTimeMin, pendingPpm, phFromVoltage,
  phSlopeEfficiency,
} from '../data/mock/firmwareModel';
import type { MockDb } from '../data/mock/generate';
import type { createMockSource } from '../data/mock/mockSource';
import {
  LocalUnreachable, type LocalDevice, type LocalResult, type LocalStatus, type PhCalState, type PhCalStep,
} from './local';

/** Probe voltage for a pH with the DFRobot_PH defaults (inverse of phFromVoltage). */
export const mvForPh = (ph: number) => 1500 + ((7 - ph) * 532) / 3;
const BUFFER_MV = { buffer7: 1508, buffer4: 2027 } as const;
const SETTLE_MS = 6000;
/** The device refuses to match a test this far from its reading; that needs a real calibration. */
const MATCH_LIMIT = { fc: 3, ph: 0.5 } as const;

export function createMockLocalDevice(
  source: ReturnType<typeof createMockSource>, opts: { now?: () => number; latencyMs?: number } = {},
) {
  const now = opts.now ?? Date.now;
  let reachable = true;
  const watchers = new Set<() => void>();
  let calStep: PhCalStep | null = null;
  let stepAt = 0;
  const captured: { v7?: number; v4?: number } = {};
  /** Corrections the device applies to its raw readings after matching owner tests. */
  const offset = { fc: 0, ph: 0 };
  const latencyMs = opts.latencyMs ?? 120; // simulated LAN round trip
  const latency = () => (latencyMs > 0 ? new Promise(r => setTimeout(r, latencyMs)) : Promise.resolve());
  const guard = async () => { await latency(); if (!reachable) throw new LocalUnreachable(); };
  const ok = (extra: Partial<LocalResult> = {}): LocalResult => ({ accepted: true, reasons: [], ...extra });
  const no = (...reasons: string[]): LocalResult => ({ accepted: false, reasons });
  const db = (): MockDb => source.db;
  const last = () => db().readings[db().readings.length - 1];

  function calState(): PhCalState | null {
    if (calStep !== 'buffer7' && calStep !== 'buffer4') return null;
    const v = probeMv();
    if (v == null || classifyPhBuffer(v) !== (calStep === 'buffer7' ? 7 : 4)) return 'buffer_mismatch';
    return now() - stepAt < SETTLE_MS ? 'not_stable' : 'ready';
  }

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
      const mv = probeMv();
      // In a buffer the device reports the pH it converts from the probe voltage; otherwise its corrected reading.
      const inBuffer = calStep === 'buffer7' || calStep === 'buffer4';
      return {
        fc: r ? r.fc + offset.fc : null, ph: inBuffer && mv != null ? phFromVoltage(mv) : r ? r.ph + offset.ph : null,
        phMv: mv, tempF: r?.tempF ?? null,
        flowOk: status.flowOk, dosingState: status.dosingState, phCalStep: calStep, phCalState: calState(),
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
      if (req.step === 'enter') { calStep = 'enter'; return ok(); }
      if (req.step === 'cancel') { calStep = null; return ok(); }
      if (req.step === 'buffer7' || req.step === 'buffer4') {
        if ('capture' in req && req.capture) {
          if (calStep !== req.step) return no('wrong_step');
          const state = calState();
          if (state !== 'ready') return no(state ?? 'wrong_step');
          const v = probeMv()!;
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
      const tempF = last()?.tempF;
      const slopePct = Math.round(phSlopeEfficiency(v7, v4, tempF != null ? (tempF - 32) / 1.8 : 25) * 100);
      offset.ph = 0; // a two-buffer calibration replaces any offset from matched tests
      source.deviceUpdate(m => { m.device.status = { ...m.device.status, lastCalibrationPh: now(), phSlopePct: slopePct }; });
      return ok({ v7, v4, slopePct, message: `Saved. Buffer 7 reads ${phFromVoltage(v7, v7, v4).toFixed(2)}.` });
    },

    async matchTest(req) {
      await guard();
      // The device compares the test with its own reading nearest the sample time (here: the logged readings).
      const near = [...db().readings].reverse().find(x => Math.abs(x.sampleTs - req.testTs) <= 30 * MIN);
      if (!near) return no('no_reading');
      const current = (req.kind === 'fc' ? near.fc : near.ph) + offset[req.kind];
      const diff = req.test - current;
      if (Math.abs(diff) > MATCH_LIMIT[req.kind]) return no('test_out_of_range');
      offset[req.kind] += diff;
      source.deviceUpdate(m => {
        m.device.status = { ...m.device.status, [req.kind === 'fc' ? 'lastCalibrationFc' : 'lastCalibrationPh']: now() };
      });
      const after = (req.kind === 'fc' ? last()!.fc : last()!.ph) + offset[req.kind];
      return ok({ readingAfter: after, message: `The ${req.kind === 'fc' ? 'chlorine sensor' : 'pH probe'} now matches your test.` });
    },

    async setLocation() {
      await guard();
      return ok({ message: 'Saved on the device.' });
    },
  };
  return device;
}

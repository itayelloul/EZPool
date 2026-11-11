/**
 * Deterministic pool + controller simulation for mock data (Build Plan Section 8 Phase 1).
 * It plays the role of the firmware: every dosing decision goes through firmwareModel.ts so the mock dose log
 * looks like what the device will write. Same seed and same start time give the same data.
 *
 * Scripted events (relative to the start of today, local time):
 *  - 9 days ago 14:00-17:00: unexpected flow loss (flow_lost alert, skipped_no_flow dose)
 *  - night before 3 days ago: 1.3 ppm extra overnight chlorine loss (algae_overnight_drop alert)
 *  - 2 days ago 10:00: forecast-based pre-dose (preemptive_heat)
 */
import { DAY, HOUR, MIN, SPEC, algaeWarning } from '../../lib/formulas';
import {
  acidDoseMl, chlorineDoseMl, chlorineStrengthAfterDays, defaultPumpGpm, mixingTimeMin, planChlorineDeltaPpm,
} from './firmwareModel';
import type { Alert, Dose, DeviceSettings, ReasonCode, Reading } from '../types';

const STEP = SPEC.sampleIntervalMin * MIN;
const PUMP_OFF_UNTIL_HOUR = 6; // pool pump scheduled off from midnight to 06:00 local
const ACID_CHECK_HOUR = 20; // Section 6.3: acid at the 8 pm check when pH reaches 7.7
const ACID_TRIGGER_PH = 7.7;
const ACID_TARGET_PH = 7.5;
const SKIP_LOG_EVERY = 3 * HOUR; // avoid one skipped row per 15 min check

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const startOfLocalDay = (tMs: number) => { const d = new Date(tMs); d.setHours(0, 0, 0, 0); return d.getTime(); };
export const floorToStep = (tMs: number) => Math.floor(tMs / STEP) * STEP;

export interface SimEvents { flowLossFrom: number; flowLossTo: number; algaeNightEnd: number; preemptiveAt: number }

export function scriptedEvents(anchorMs: number): SimEvents {
  const today = startOfLocalDay(anchorMs);
  return {
    flowLossFrom: today - 9 * DAY + 14 * HOUR,
    flowLossTo: today - 9 * DAY + 17 * HOUR,
    algaeNightEnd: today - 3 * DAY + PUMP_OFF_UNTIL_HOUR * HOUR,
    preemptiveAt: today - 2 * DAY + 10 * HOUR,
  };
}

export interface StepOutput { reading: Reading | null; doses: Dose[]; alerts: Alert[]; doseUpdates: Dose[] }

export class PoolSimulator {
  private rand: () => number;
  // Chemistry the probe sees once mixed, and chemical added but not yet mixed (Section 6.4).
  private fc = 2.0;
  private fcUnmixed = 0;
  private ph = 7.5;
  private phUnmixed = 0;
  private lastChlorineMs: number | null = null;
  private lastAcidMs: number | null = null;
  private acidDue = false;
  private lastSkipLog = new Map<ReasonCode, number>();
  private lastReading: Reading | null = null;
  private inOutage = false;
  private awaitingAfter: Dose[] = [];
  private dayKey = 0;
  private todayClMl = 0;
  private seq = 0;

  constructor(
    private events: SimEvents,
    private chlorineRefillMs: number,
    seed = 42,
  ) {
    this.rand = mulberry32(seed);
  }

  private noise(amp: number) { return (this.rand() * 2 - 1) * amp; }
  private id(prefix: string, tMs: number) { return `${prefix}-${tMs}-${this.seq++}`; }

  /** Bin strength the device reports in status.binStrengthPct (Section 6.6). */
  binStrengthPct(tMs: number) {
    return chlorineStrengthAfterDays(SPEC.chlorineStrengthFreshPct, Math.max(0, tMs - this.chlorineRefillMs) / DAY, 82);
  }
  chlorineRefilled(tMs: number) { this.chlorineRefillMs = tMs; }

  pumpOn(tMs: number) {
    if (tMs >= this.events.flowLossFrom && tMs < this.events.flowLossTo) return false;
    return new Date(tMs).getHours() >= PUMP_OFF_UNTIL_HOUR;
  }

  /** Advance one 15 minute check ending at tMs. */
  step(tMs: number, settings: DeviceSettings): StepOutput {
    const out: StepOutput = { reading: null, doses: [], alerts: [], doseUpdates: [] };
    const hour = new Date(tMs).getHours();
    const flow = this.pumpOn(tMs);
    const T = mixingTimeMin(settings.poolGal, settings.pumpGpm ?? defaultPumpGpm(settings.poolGal));

    // Chlorine demand, faster in midday sun (about 2 ppm/day in a stabilized pool). Unmixed chlorine is consumed too.
    const tauH = hour >= 9 && hour < 18 ? 16 : 40;
    const decay = Math.exp(-STEP / HOUR / tauH);
    this.fc *= decay;
    this.fcUnmixed *= decay;
    const algaeNight = tMs > this.events.algaeNightEnd - PUMP_OFF_UNTIL_HOUR * HOUR && tMs <= this.events.algaeNightEnd;
    if (algaeNight) this.fc -= 1.3 / ((PUMP_OFF_UNTIL_HOUR * HOUR) / STEP);
    this.fc = Math.max(0, this.fc);

    if (flow) {
      const k = 1 - Math.exp(-STEP / MIN / T);
      const fcIn = this.fcUnmixed * k; this.fcUnmixed -= fcIn; this.fc += fcIn;
      const phIn = this.phUnmixed * k; this.phUnmixed -= phIn; this.ph += phIn;
      this.ph += 0.0015; // chlorine and aeration push pH up while circulating
    }

    const day = startOfLocalDay(tMs);
    if (day !== this.dayKey) { this.dayKey = day; this.todayClMl = 0; }

    // Unscheduled flow loss: alert and one skipped dose; resolve when flow returns.
    const outage = tMs >= this.events.flowLossFrom && tMs < this.events.flowLossTo;
    if (outage && !this.inOutage) {
      this.inOutage = true;
      out.alerts.push({
        id: this.id('alert', tMs), ts: tMs, key: 'flow_lost', severity: 'safety', title: 'No water flow',
        body: 'The sensor pod stopped detecting water flow, so dosing is paused. Check that the pool pump is running.',
        resolvedTs: this.events.flowLossTo, seen: true,
      });
      out.doses.push(this.skip(tMs, 'chlorine', 'skipped_no_flow'));
    }
    if (!outage) this.inOutage = false;

    if (!flow) return out; // no valid readings without flow

    const reading: Reading = {
      id: String(tMs), sampleTs: tMs, receivedTs: tMs + 4_200, flowOk: true,
      fc: round(Math.max(0, this.fc + this.noise(0.05)), 2),
      ph: round(this.ph + this.noise(0.02), 2),
      tempF: round(82 + 3 * Math.sin(((hour - 9) / 24) * 2 * Math.PI) + this.noise(0.3), 1),
    };
    out.reading = reading;

    // First reading after the pump restarts: overnight drop check (Section 6.9).
    if (this.lastReading && tMs - this.lastReading.sampleTs > 2 * HOUR && algaeWarning(this.lastReading.fc, reading.fc)) {
      const drop = this.lastReading.fc - reading.fc;
      out.alerts.push({
        id: this.id('alert', tMs), ts: tMs + 10 * MIN, key: 'algae_overnight_drop', severity: 'warning',
        title: 'Chlorine dropped overnight',
        body: `Chlorine dropped ${drop.toFixed(1)} ppm overnight. This can be an early sign of algae. Check the pool and brush the walls.`,
        resolvedTs: tMs + DAY, seen: true,
      });
    }
    this.lastReading = reading;

    // Fill in "after" readings about 30 minutes later (Section 5.3).
    this.awaitingAfter = this.awaitingAfter.filter(d => {
      if (tMs < d.ts + 30 * MIN) return true;
      const upd = { ...d, fcAfter: reading.fc, phAfter: reading.ph };
      out.doseUpdates.push(upd);
      return false;
    });

    if (settings.pausedDosing) {
      if (planChlorineDeltaPpm(reading.fc, settings.fcTargetPpm, this.fcUnmixed) > 0) {
        const s = this.skipThrottled(tMs, 'chlorine', 'skipped_paused', reading);
        if (s) out.doses.push(s);
      }
      return out;
    }

    // Acid first (one pump at a time, acid first), at the evening check.
    if (hour === ACID_CHECK_HOUR && new Date(tMs).getMinutes() === 0 && reading.ph >= ACID_TRIGGER_PH) this.acidDue = true;
    if (this.acidDue) {
      const sinceCl = this.lastChlorineMs == null ? Infinity : tMs - this.lastChlorineMs;
      if (sinceCl < SPEC.dosingSeparationMin * MIN) {
        const s = this.skipThrottled(tMs, 'acid', 'skipped_30min_gap', reading);
        if (s) out.doses.push({ ...s, gapMin: sinceCl / MIN });
      } else {
        const dPh = reading.ph - ACID_TARGET_PH;
        const ml = acidDoseMl(dPh, settings.poolGal);
        this.phUnmixed -= dPh;
        this.lastAcidMs = tMs;
        this.acidDue = false;
        const d = this.done(tMs, 'acid', ml, 'ph_high_correction', reading);
        out.doses.push(d); this.awaitingAfter.push(d);
        return out; // never both chemicals in one check
      }
    }

    const strength = this.binStrengthPct(tMs);
    let delta = planChlorineDeltaPpm(reading.fc, settings.fcTargetPpm, this.fcUnmixed);
    let reason: ReasonCode = this.fcUnmixed > 0.05 ? 'below_target_pending_considered' : 'below_target';
    if (tMs === this.events.preemptiveAt) { delta = Math.max(delta, 0.5); reason = 'preemptive_heat'; }

    if (delta <= 0) {
      if (settings.fcTargetPpm - reading.fc > SPEC.fcToleranceAppPpm) {
        const s = this.skipThrottled(tMs, 'chlorine', 'skipped_pending_dose_covers', reading);
        if (s) out.doses.push(s);
      }
      return out;
    }
    const sinceAcid = this.lastAcidMs == null ? Infinity : tMs - this.lastAcidMs;
    if (sinceAcid < SPEC.dosingSeparationMin * MIN) {
      const s = this.skipThrottled(tMs, 'chlorine', 'skipped_30min_gap', reading);
      if (s) out.doses.push({ ...s, gapMin: sinceAcid / MIN });
      return out;
    }
    if (reading.fc + this.fcUnmixed + delta > SPEC.fcOverdoseLimitPpm) {
      const s = this.skipThrottled(tMs, 'chlorine', 'skipped_would_exceed_fc_10', reading);
      if (s) out.doses.push(s);
      return out;
    }
    const ml = chlorineDoseMl(delta, settings.poolGal, strength);
    if (this.todayClMl + ml > settings.dailyChlorineLimitMl) {
      const s = this.skipThrottled(tMs, 'chlorine', 'skipped_daily_limit', reading);
      if (s) out.doses.push(s);
      return out;
    }
    const pending = this.fcUnmixed;
    this.fcUnmixed += delta;
    this.lastChlorineMs = tMs;
    this.todayClMl += ml;
    const d = { ...this.done(tMs, 'chlorine', ml, reason, reading, pending), expectedFcRisePpm: round(delta, 2) };
    if (reason === 'preemptive_heat') {
      d.forecastNote = 'A hot, sunny day is forecast, so the device added a little chlorine this morning to stay ahead of it.';
    }
    out.doses.push(d); this.awaitingAfter.push(d);
    return out;
  }

  private done(tMs: number, chem: Dose['chem'], ml: number, reason: ReasonCode, r: Reading, pending?: number): Dose {
    return {
      id: this.id('dose', tMs), ts: tMs, chem, ml: round(ml, 0), status: 'done', reason, manual: false,
      fcBefore: r.fc, phBefore: r.ph, ...(pending ? { pendingPpm: round(pending, 2) } : {}),
    };
  }

  private skip(tMs: number, chem: Dose['chem'], reason: ReasonCode, r?: Reading): Dose {
    return {
      id: this.id('dose', tMs), ts: tMs, chem, ml: 0, status: 'skipped', reason, manual: false,
      ...(r ? { fcBefore: r.fc, phBefore: r.ph } : {}),
      ...(reason === 'skipped_pending_dose_covers' ? { pendingPpm: round(this.fcUnmixed, 2) } : {}),
    };
  }

  private skipThrottled(tMs: number, chem: Dose['chem'], reason: ReasonCode, r: Reading): Dose | null {
    const last = this.lastSkipLog.get(reason);
    if (last != null && tMs - last < SKIP_LOG_EVERY) return null;
    this.lastSkipLog.set(reason, tMs);
    return this.skip(tMs, chem, reason, r);
  }
}

const round = (v: number, digits: number) => { const p = 10 ** digits; return Math.round(v * p) / p; };
